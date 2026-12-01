import type { FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { BoardRole, Prisma } from '../../generated/prisma/client.js';
import { HttpError } from '../../lib/http-error.js';
import { isUniqueViolation } from '../../lib/prisma-errors.js';
import { changeMeta } from '../../realtime/realtime.plugin.js';
import {
  boardNotFound,
  OWNER_ROLES,
  READ_ROLES,
  requireBoardRole,
  WRITE_ROLES,
} from './board-access.js';
import { bumpVersion } from './board-version.js';
import {
  boardDetailSchema,
  boardParams,
  boardSummarySchema,
  cardParams,
  cardSchema,
  columnParams,
  columnSchema,
  moveCardBody,
  titleBody,
} from './boards.schemas.js';
import membersRoutes from './members.routes.js';
import { positionAfter, positionBetween } from './positions.js';

const cardSelect = { id: true, columnId: true, title: true, position: true } as const;
const columnSelect = { id: true, boardId: true, title: true, position: true } as const;

const columnNotFound = () => new HttpError(404, 'Column not found');
const cardNotFound = () => new HttpError(404, 'Card not found');

/** Два клиента одновременно получили один и тот же ключ позиции */
function positionConflict(error: unknown): never {
  throw isUniqueViolation(error)
    ? new HttpError(409, 'Position conflict, retry the request')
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

/**
 * CRUD досок, колонок и карточек. Все маршруты требуют access-токен (app.authenticate),
 * доступ к конкретной доске проверяет preHandler requireBoardRole.
 *
 * Каждая запись — одна транзакция, которая начинается с bumpVersion. Событие в комнату
 * доски уходит только после коммита (app.realtime.publish вне $transaction).
 */
const boardsRoutes: FastifyPluginAsyncZod = async (app) => {
  app.decorateRequest('boardRole', null);
  app.addHook('onRequest', app.authenticate);
  // Маршруты участников живут в дочернем плагине и наследуют этот onRequest-хук
  await app.register(membersRoutes);

  const canRead = requireBoardRole(READ_ROLES);
  const canWrite = requireBoardRole(WRITE_ROLES);
  const ownerOnly = requireBoardRole(OWNER_ROLES);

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
    { schema: { body: titleBody, response: { 201: boardSummarySchema } } },
    async (request, reply) => {
      // Доска и членство создателя с ролью owner создаются атомарно; версия начинается с 0
      const board = await app.prisma.board.create({
        data: {
          title: request.body.title,
          members: { create: { userId: request.user.sub, role: 'owner' } },
        },
        select: { id: true, title: true },
      });
      return reply.status(201).send({ ...board, role: 'owner' as const });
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

  app.patch(
    '/:boardId',
    {
      preHandler: canWrite,
      schema: { params: boardParams, body: titleBody, response: { 200: boardSummarySchema } },
    },
    async (request) => {
      const { boardId } = request.params;
      const { version, board } = await app.prisma.$transaction(async (tx) => {
        const version = await bumpVersion(tx, boardId);
        const board = await tx.board.update({
          where: { id: boardId },
          data: { title: request.body.title },
          select: { id: true, title: true },
        });
        return { version, board };
      });
      app.realtime.publish('board:updated', { ...changeMeta(request, boardId, version), board });
      return { ...board, role: roleOf(request) };
    },
  );

  app.delete(
    '/:boardId',
    { preHandler: ownerOnly, schema: { params: boardParams } },
    async (request, reply) => {
      const { boardId } = request.params;
      // Колонки, карточки и участники удаляются каскадом
      const version = await app.prisma.$transaction(async (tx) => {
        const version = await bumpVersion(tx, boardId);
        await tx.board.delete({ where: { id: boardId } });
        return version;
      });
      app.realtime.publish('board:deleted', changeMeta(request, boardId, version));
      await app.realtime.closeBoard(boardId);
      return reply.status(204).send();
    },
  );

  // ——— Колонки ———

  app.post(
    '/:boardId/columns',
    {
      preHandler: canWrite,
      schema: { params: boardParams, body: titleBody, response: { 201: columnSchema } },
    },
    async (request, reply) => {
      const { boardId } = request.params;
      const { version, column } = await app.prisma
        .$transaction(async (tx) => {
          const version = await bumpVersion(tx, boardId);
          const last = await tx.column.findFirst({
            where: { boardId },
            orderBy: { position: 'desc' },
            select: { position: true },
          });
          const column = await tx.column.create({
            data: {
              boardId,
              title: request.body.title,
              position: positionAfter(last?.position ?? null),
            },
            select: columnSelect,
          });
          return { version, column };
        })
        .catch(positionConflict);
      app.realtime.publish('column:created', { ...changeMeta(request, boardId, version), column });
      return reply.status(201).send(column);
    },
  );

  app.patch(
    '/:boardId/columns/:columnId',
    {
      preHandler: canWrite,
      schema: { params: columnParams, body: titleBody, response: { 200: columnSchema } },
    },
    async (request) => {
      const { boardId, columnId } = request.params;
      const { version, column } = await app.prisma.$transaction(async (tx) => {
        const version = await bumpVersion(tx, boardId);
        await findColumn(tx, boardId, columnId);
        const column = await tx.column.update({
          where: { id: columnId },
          data: { title: request.body.title },
          select: columnSelect,
        });
        return { version, column };
      });
      app.realtime.publish('column:updated', { ...changeMeta(request, boardId, version), column });
      return column;
    },
  );

  app.delete(
    '/:boardId/columns/:columnId',
    { preHandler: canWrite, schema: { params: columnParams } },
    async (request, reply) => {
      const { boardId, columnId } = request.params;
      const version = await app.prisma.$transaction(async (tx) => {
        const version = await bumpVersion(tx, boardId);
        await findColumn(tx, boardId, columnId);
        // Карточки колонки удаляются каскадом
        await tx.column.delete({ where: { id: columnId } });
        return version;
      });
      app.realtime.publish('column:deleted', {
        ...changeMeta(request, boardId, version),
        columnId,
      });
      return reply.status(204).send();
    },
  );

  // ——— Карточки ———

  app.post(
    '/:boardId/columns/:columnId/cards',
    {
      preHandler: canWrite,
      schema: { params: columnParams, body: titleBody, response: { 201: cardSchema } },
    },
    async (request, reply) => {
      const { boardId, columnId } = request.params;
      const { version, card } = await app.prisma
        .$transaction(async (tx) => {
          const version = await bumpVersion(tx, boardId);
          await findColumn(tx, boardId, columnId);
          const last = await tx.card.findFirst({
            where: { columnId },
            orderBy: { position: 'desc' },
            select: { position: true },
          });
          const card = await tx.card.create({
            data: {
              columnId,
              title: request.body.title,
              position: positionAfter(last?.position ?? null),
            },
            select: cardSelect,
          });
          return { version, card };
        })
        .catch(positionConflict);
      app.realtime.publish('card:created', { ...changeMeta(request, boardId, version), card });
      return reply.status(201).send(card);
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
    async (request) => {
      const { boardId, cardId } = request.params;
      const { version, card } = await app.prisma.$transaction(async (tx) => {
        const version = await bumpVersion(tx, boardId);
        await findCard(tx, boardId, cardId);
        const card = await tx.card.update({
          where: { id: cardId },
          data: { title: request.body.title },
          select: cardSelect,
        });
        return { version, card };
      });
      app.realtime.publish('card:updated', { ...changeMeta(request, boardId, version), card });
      return card;
    },
  );

  app.delete(
    '/:boardId/cards/:cardId',
    { preHandler: canWrite, schema: { params: cardParams } },
    async (request, reply) => {
      const { boardId, cardId } = request.params;
      const version = await app.prisma.$transaction(async (tx) => {
        const version = await bumpVersion(tx, boardId);
        await findCard(tx, boardId, cardId);
        await tx.card.delete({ where: { id: cardId } });
        return version;
      });
      app.realtime.publish('card:deleted', { ...changeMeta(request, boardId, version), cardId });
      return reply.status(204).send();
    },
  );

  /**
   * Перемещение карточки (в том числе в другую колонку той же доски).
   * Клиент называет соседей в целевой колонке: afterCardId (сверху) и beforeCardId (снизу),
   * null означает край колонки. Если соседи уже не соседние (кто-то успел подвинуть
   * карточки), отвечаем 409, чтобы клиент перечитал доску.
   */
  app.post(
    '/:boardId/cards/:cardId/move',
    {
      preHandler: canWrite,
      schema: { params: cardParams, body: moveCardBody, response: { 200: cardSchema } },
    },
    async (request) => {
      const { boardId, cardId } = request.params;
      const { columnId, afterCardId, beforeCardId } = request.body;
      if (afterCardId === cardId || beforeCardId === cardId) {
        throw new HttpError(400, 'A card cannot be its own neighbour');
      }

      // Проверки соседей внутри транзакции: строка доски уже заблокирована bumpVersion,
      // поэтому между проверкой и записью никто другой порядок не поменяет
      const { version, card } = await app.prisma
        .$transaction(async (tx) => {
          const version = await bumpVersion(tx, boardId);
          await findCard(tx, boardId, cardId);
          await findColumn(tx, boardId, columnId);

          const neighbourPosition = async (id: string | null): Promise<string | null> => {
            if (!id) return null;
            const neighbour = await tx.card.findFirst({
              where: { id, columnId },
              select: { position: true },
            });
            if (!neighbour) throw new HttpError(409, 'Neighbour card is not in the target column');
            return neighbour.position;
          };
          const after = await neighbourPosition(afterCardId);
          const before = await neighbourPosition(beforeCardId);

          if (after !== null && before !== null && after >= before) {
            throw new HttpError(409, 'Neighbour cards are in the wrong order');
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
            throw new HttpError(409, 'Neighbour cards are not adjacent, reload the board');
          }

          const card = await tx.card.update({
            where: { id: cardId },
            data: { columnId, position: positionBetween(after, before) },
            select: cardSelect,
          });
          return { version, card };
        })
        .catch(positionConflict);
      app.realtime.publish('card:moved', { ...changeMeta(request, boardId, version), card });
      return card;
    },
  );
};

export default boardsRoutes;
