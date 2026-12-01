import type { FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { BoardRole, Prisma } from '../../generated/prisma/client.js';
import { HttpError } from '../../lib/http-error.js';
import { isUniqueViolation } from '../../lib/prisma-errors.js';
import {
  boardNotFound,
  OWNER_ROLES,
  READ_ROLES,
  requireBoardRole,
  WRITE_ROLES,
} from './board-access.js';
import {
  AlreadyApplied,
  idempotentActor,
  replayAppliedOperation,
  runBoardCreate,
  runBoardWrite,
  sendOutcome,
} from './board-write.js';
import {
  boardChangesSchema,
  boardDetailSchema,
  boardParams,
  boardSummarySchema,
  cardParams,
  cardSchema,
  changesQuery,
  columnParams,
  columnSchema,
  createEntityBody,
  moveCardBody,
  titleBody,
} from './boards.schemas.js';
import membersRoutes from './members.routes.js';
import { positionAfter, positionBetween } from './positions.js';

const cardSelect = { id: true, columnId: true, title: true, position: true } as const;
const columnSelect = { id: true, boardId: true, title: true, position: true } as const;

/** Сколько изменений отдаёт один запрос дельты */
export const CHANGES_PAGE_SIZE = 500;

const columnNotFound = () => new HttpError(404, 'Column not found', 'COLUMN_NOT_FOUND');
const cardNotFound = () => new HttpError(404, 'Card not found', 'CARD_NOT_FOUND');
const positionConflictError = (message: string) => new HttpError(409, message, 'POSITION_CONFLICT');
const idConflict = () =>
  new HttpError(409, 'This id is already taken by another entity', 'ID_CONFLICT');
const resyncRequired = (message: string) => new HttpError(410, message, 'RESYNC_REQUIRED');

/** Два клиента одновременно получили один и тот же ключ позиции */
function positionConflict(error: unknown): never {
  throw isUniqueViolation(error)
    ? positionConflictError('Position conflict, retry the request')
    : error;
}

function roleOf(request: FastifyRequest): BoardRole {
  if (!request.boardRole) throw boardNotFound();
  return request.boardRole;
}

// Колонка и карточка ищутся только внутри доски из URL: чужие id дают 404
async function findColumn(tx: Prisma.TransactionClient, boardId: string, columnId: string) {
  const column = await tx.column.findFirst({
    where: { id: columnId, boardId },
    select: columnSelect,
  });
  if (!column) throw columnNotFound();
  return column;
}

async function findCard(tx: Prisma.TransactionClient, boardId: string, cardId: string) {
  const card = await tx.card.findFirst({
    where: { id: cardId, column: { boardId } },
    select: cardSelect,
  });
  if (!card) throw cardNotFound();
  return card;
}

/** Кто создал сущность с этим id на доске (по журналу); null — на этой доске её не создавали */
async function creatorOf(
  tx: Prisma.TransactionClient,
  boardId: string,
  entityId: string,
  type: 'card:created' | 'column:created',
): Promise<string | null> {
  const change = await tx.boardChange.findFirst({
    where: { boardId, entityId, type },
    select: { actorId: true },
  });
  return change?.actorId ?? null;
}

/**
 * Клиентский id при создании (вызывать под блокировкой доски):
 * - id свободен — создаём;
 * - сущность с этим id уже есть на этой доске и её создал этот же пользователь — это повтор:
 *   откат и ответ 201 с её текущим состоянием (AlreadyApplied);
 * - этот пользователь создавал её здесь, но её уже удалили — 404, как для любой правки
 *   удалённой сущности (повтор не воскрешает её);
 * - id занят на другой доске или другим пользователем — 409 ID_CONFLICT.
 */
function checkClientId(
  existing: { boardId: string; entity: unknown } | null,
  creator: string | null,
  boardId: string,
  userId: string,
  gone: () => HttpError,
): void {
  if (existing) {
    if (existing.boardId === boardId && creator === userId) {
      throw new AlreadyApplied({ status: 201, body: existing.entity });
    }
    throw idConflict();
  }
  if (creator !== null) throw creator === userId ? gone() : idConflict();
}

/**
 * CRUD досок, колонок и карточек. Все маршруты требуют access-токен (app.authenticate),
 * доступ к конкретной доске проверяет preHandler requireBoardRole.
 *
 * Каждая запись идёт через runBoardWrite: одна транзакция, bumpVersion первой командой,
 * ровно одна строка журнала (recordChange), X-Op-Id в той же транзакции, событие в комнату
 * доски только после коммита. Повтор X-Op-Id отвечает сохранённым ответом ещё до проверки
 * роли (replayAppliedOperation).
 */
const boardsRoutes: FastifyPluginAsyncZod = async (app) => {
  app.decorateRequest('boardRole', null);
  app.addHook('onRequest', app.authenticate);
  // Маршруты участников живут в дочернем плагине и наследуют этот onRequest-хук
  await app.register(membersRoutes);

  const canRead = requireBoardRole(READ_ROLES);
  const canWrite = [replayAppliedOperation, requireBoardRole(WRITE_ROLES)];
  const ownerOnly = [replayAppliedOperation, requireBoardRole(OWNER_ROLES)];

  // ——— Доски ———

  app.get('/', { schema: { response: { 200: z.array(boardSummarySchema) } } }, async (request) => {
    const memberships = await app.prisma.boardMember.findMany({
      where: { userId: request.user.sub },
      select: { role: true, board: { select: { id: true, title: true } } },
      orderBy: { board: { createdAt: 'asc' } },
    });
    return memberships.map(({ role, board }) => ({ ...board, role }));
  });

  app.post(
    '/',
    {
      preHandler: replayAppliedOperation,
      schema: { body: titleBody, response: { 201: boardSummarySchema } },
    },
    async (request, reply) => {
      // Доска и членство создателя с ролью owner создаются атомарно; версия начинается с 0,
      // журнала у создания нет: в комнате доски ещё никого
      const outcome = await runBoardCreate(app, idempotentActor(request), async (tx) => {
        const board = await tx.board.create({
          data: {
            title: request.body.title,
            members: { create: { userId: request.user.sub, role: 'owner' } },
          },
          select: { id: true, title: true },
        });
        return {
          boardId: board.id,
          response: { status: 201, body: { ...board, role: 'owner' as const } },
        };
      });
      return sendOutcome(reply, outcome);
    },
  );

  app.get(
    '/:boardId',
    {
      preHandler: canRead,
      schema: { params: boardParams, response: { 200: boardDetailSchema } },
    },
    async (request) => {
      const board = await app.prisma.board.findUnique({
        where: { id: request.params.boardId },
        select: {
          id: true,
          title: true,
          version: true,
          columns: {
            orderBy: { position: 'asc' },
            select: {
              ...columnSelect,
              cards: { orderBy: { position: 'asc' }, select: cardSelect },
            },
          },
        },
      });
      if (!board) throw boardNotFound();
      return { ...board, role: roleOf(request) };
    },
  );

  /**
   * Дельта для догона после офлайна: изменения доски после версии since, строго по
   * возрастанию, не больше CHANGES_PAGE_SIZE за раз (hasMore — повторить с последней версией).
   * Если since из будущего или цепочка журнала после since уже не непрерывна —
   * 410 RESYNC_REQUIRED: клиент перечитывает доску целиком.
   */
  app.get(
    '/:boardId/changes',
    {
      preHandler: canRead,
      schema: {
        params: boardParams,
        querystring: changesQuery,
        response: { 200: boardChangesSchema },
      },
    },
    async (request) => {
      const { boardId } = request.params;
      const { since } = request.query;
      const board = await app.prisma.board.findUnique({
        where: { id: boardId },
        select: { version: true },
      });
      if (!board) throw boardNotFound();
      const currentVersion = board.version;

      if (since > currentVersion) {
        throw resyncRequired('The requested version is ahead of the board, reload the board');
      }
      if (since === currentVersion) return { currentVersion, changes: [], hasMore: false };

      // Только до прочитанной версии: изменения, закоммиченные после, придут в следующий раз
      const rows = await app.prisma.boardChange.findMany({
        where: { boardId, version: { gt: since, lte: currentVersion } },
        orderBy: { version: 'asc' },
        take: CHANGES_PAGE_SIZE + 1,
        select: {
          version: true,
          type: true,
          entityId: true,
          actorId: true,
          createdAt: true,
          payload: true,
        },
      });
      const hasMore = rows.length > CHANGES_PAGE_SIZE;
      const page = rows.slice(0, CHANGES_PAGE_SIZE);
      // Цепочка должна идти от since + 1 без пропусков (и до текущей версии, если это всё):
      // иначе часть журнала уже вычищена (или доска старше журнала)
      const continuous =
        page.length > 0 &&
        page.every((row, index) => row.version === since + 1 + index) &&
        (hasMore || page.at(-1)?.version === currentVersion);
      if (!continuous) {
        throw resyncRequired(
          'Changes after this version are no longer available, reload the board',
        );
      }

      return {
        currentVersion,
        hasMore,
        changes: page.map((row) => ({
          ...row,
          createdAt: row.createdAt.toISOString(),
          payload: row.payload as Record<string, unknown>,
        })),
      };
    },
  );

  app.patch(
    '/:boardId',
    {
      preHandler: canWrite,
      schema: { params: boardParams, body: titleBody, response: { 200: boardSummarySchema } },
    },
    async (request, reply) => {
      const { boardId } = request.params;
      const role = roleOf(request);
      const outcome = await runBoardWrite(
        app,
        idempotentActor(request),
        boardId,
        async ({ tx, record }) => {
          const board = await tx.board.update({
            where: { id: boardId },
            data: { title: request.body.title },
            select: { id: true, title: true },
          });
          await record('board:updated', { board });
          return { status: 200, body: { ...board, role } };
        },
      );
      return sendOutcome(reply, outcome);
    },
  );

  app.delete(
    '/:boardId',
    { preHandler: ownerOnly, schema: { params: boardParams } },
    async (request, reply) => {
      const { boardId } = request.params;
      const outcome = await runBoardWrite(
        app,
        idempotentActor(request),
        boardId,
        async ({ tx, record }) => {
          // Событие проходит через журнал, но его строка уходит каскадом вместе с доской
          // (как колонки, карточки и участники): дельты у удалённой доски нет, только 404
          await record('board:deleted', {});
          await tx.board.delete({ where: { id: boardId } });
          return { status: 204, body: null };
        },
      );
      if (!outcome.replayed) await app.realtime.closeBoard(boardId);
      return sendOutcome(reply, outcome);
    },
  );

  // ——— Колонки ———

  app.post(
    '/:boardId/columns',
    {
      preHandler: canWrite,
      schema: { params: boardParams, body: createEntityBody, response: { 201: columnSchema } },
    },
    async (request, reply) => {
      const { boardId } = request.params;
      const { id, title } = request.body;
      const actor = idempotentActor(request);
      const outcome = await runBoardWrite(app, actor, boardId, async ({ tx, record }) => {
        if (id) {
          const existing = await tx.column.findUnique({ where: { id }, select: columnSelect });
          checkClientId(
            existing && { boardId: existing.boardId, entity: existing },
            await creatorOf(tx, boardId, id, 'column:created'),
            boardId,
            actor.userId,
            columnNotFound,
          );
        }
        const last = await tx.column.findFirst({
          where: { boardId },
          orderBy: { position: 'desc' },
          select: { position: true },
        });
        const column = await tx.column
          .create({
            data: {
              ...(id ? { id } : {}),
              boardId,
              title,
              position: positionAfter(last?.position ?? null),
            },
            select: columnSelect,
          })
          .catch(positionConflict);
        await record('column:created', { column });
        return { status: 201, body: column };
      });
      return sendOutcome(reply, outcome);
    },
  );

  app.patch(
    '/:boardId/columns/:columnId',
    {
      preHandler: canWrite,
      schema: { params: columnParams, body: titleBody, response: { 200: columnSchema } },
    },
    async (request, reply) => {
      const { boardId, columnId } = request.params;
      const outcome = await runBoardWrite(
        app,
        idempotentActor(request),
        boardId,
        async ({ tx, record }) => {
          await findColumn(tx, boardId, columnId);
          const column = await tx.column.update({
            where: { id: columnId },
            data: { title: request.body.title },
            select: columnSelect,
          });
          await record('column:updated', { column });
          return { status: 200, body: column };
        },
      );
      return sendOutcome(reply, outcome);
    },
  );

  app.delete(
    '/:boardId/columns/:columnId',
    { preHandler: canWrite, schema: { params: columnParams } },
    async (request, reply) => {
      const { boardId, columnId } = request.params;
      const outcome = await runBoardWrite(
        app,
        idempotentActor(request),
        boardId,
        async ({ tx, record }) => {
          await findColumn(tx, boardId, columnId);
          // Карточки колонки удаляются каскадом
          await tx.column.delete({ where: { id: columnId } });
          await record('column:deleted', { columnId });
          return { status: 204, body: null };
        },
      );
      return sendOutcome(reply, outcome);
    },
  );

  // ——— Карточки ———

  app.post(
    '/:boardId/columns/:columnId/cards',
    {
      preHandler: canWrite,
      schema: { params: columnParams, body: createEntityBody, response: { 201: cardSchema } },
    },
    async (request, reply) => {
      const { boardId, columnId } = request.params;
      const { id, title } = request.body;
      const actor = idempotentActor(request);
      const outcome = await runBoardWrite(app, actor, boardId, async ({ tx, record }) => {
        if (id) {
          const existing = await tx.card.findUnique({
            where: { id },
            select: { ...cardSelect, column: { select: { boardId: true } } },
          });
          checkClientId(
            existing && {
              boardId: existing.column.boardId,
              entity: {
                id: existing.id,
                columnId: existing.columnId,
                title: existing.title,
                position: existing.position,
              },
            },
            await creatorOf(tx, boardId, id, 'card:created'),
            boardId,
            actor.userId,
            cardNotFound,
          );
        }
        await findColumn(tx, boardId, columnId);
        const last = await tx.card.findFirst({
          where: { columnId },
          orderBy: { position: 'desc' },
          select: { position: true },
        });
        const card = await tx.card
          .create({
            data: {
              ...(id ? { id } : {}),
              columnId,
              title,
              position: positionAfter(last?.position ?? null),
            },
            select: cardSelect,
          })
          .catch(positionConflict);
        await record('card:created', { card });
        return { status: 201, body: card };
      });
      return sendOutcome(reply, outcome);
    },
  );

  app.get(
    '/:boardId/cards/:cardId',
    { preHandler: canRead, schema: { params: cardParams, response: { 200: cardSchema } } },
    async (request) => findCard(app.prisma, request.params.boardId, request.params.cardId),
  );

  app.patch(
    '/:boardId/cards/:cardId',
    {
      preHandler: canWrite,
      schema: { params: cardParams, body: titleBody, response: { 200: cardSchema } },
    },
    async (request, reply) => {
      const { boardId, cardId } = request.params;
      const outcome = await runBoardWrite(
        app,
        idempotentActor(request),
        boardId,
        async ({ tx, record }) => {
          await findCard(tx, boardId, cardId);
          const card = await tx.card.update({
            where: { id: cardId },
            data: { title: request.body.title },
            select: cardSelect,
          });
          await record('card:updated', { card });
          return { status: 200, body: card };
        },
      );
      return sendOutcome(reply, outcome);
    },
  );

  app.delete(
    '/:boardId/cards/:cardId',
    { preHandler: canWrite, schema: { params: cardParams } },
    async (request, reply) => {
      const { boardId, cardId } = request.params;
      const outcome = await runBoardWrite(
        app,
        idempotentActor(request),
        boardId,
        async ({ tx, record }) => {
          await findCard(tx, boardId, cardId);
          await tx.card.delete({ where: { id: cardId } });
          await record('card:deleted', { cardId });
          return { status: 204, body: null };
        },
      );
      return sendOutcome(reply, outcome);
    },
  );

  /**
   * Перемещение карточки (в том числе в другую колонку той же доски).
   * Клиент называет соседей в целевой колонке: afterCardId (сверху) и beforeCardId (снизу),
   * null означает край колонки. Если соседи уже не соседние (кто-то успел подвинуть
   * карточки), отвечаем 409 POSITION_CONFLICT, чтобы клиент перечитал доску.
   */
  app.post(
    '/:boardId/cards/:cardId/move',
    {
      preHandler: canWrite,
      schema: { params: cardParams, body: moveCardBody, response: { 200: cardSchema } },
    },
    async (request, reply) => {
      const { boardId, cardId } = request.params;
      const { columnId, afterCardId, beforeCardId } = request.body;
      if (afterCardId === cardId || beforeCardId === cardId) {
        throw new HttpError(400, 'A card cannot be its own neighbour', 'INVALID_NEIGHBOUR');
      }

      // Проверки соседей внутри транзакции: строка доски уже заблокирована bumpVersion,
      // поэтому между проверкой и записью никто другой порядок не поменяет
      const outcome = await runBoardWrite(
        app,
        idempotentActor(request),
        boardId,
        async ({ tx, record }) => {
          await findCard(tx, boardId, cardId);
          await findColumn(tx, boardId, columnId);

          const neighbourPosition = async (id: string | null): Promise<string | null> => {
            if (!id) return null;
            const neighbour = await tx.card.findFirst({
              where: { id, columnId },
              select: { position: true },
            });
            if (!neighbour) {
              throw positionConflictError('Neighbour card is not in the target column');
            }
            return neighbour.position;
          };
          const after = await neighbourPosition(afterCardId);
          const before = await neighbourPosition(beforeCardId);

          if (after !== null && before !== null && after >= before) {
            throw positionConflictError('Neighbour cards are in the wrong order');
          }
          const cardsBetween = await tx.card.count({
            where: {
              columnId,
              id: { not: cardId },
              position: {
                ...(after !== null ? { gt: after } : {}),
                ...(before !== null ? { lt: before } : {}),
              },
            },
          });
          if (cardsBetween > 0) {
            throw positionConflictError('Neighbour cards are not adjacent, reload the board');
          }

          const card = await tx.card
            .update({
              where: { id: cardId },
              data: { columnId, position: positionBetween(after, before) },
              select: cardSelect,
            })
            .catch(positionConflict);
          await record('card:moved', { card });
          return { status: 200, body: card };
        },
      );
      return sendOutcome(reply, outcome);
    },
  );
};

export default boardsRoutes;
