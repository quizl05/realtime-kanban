import type { FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { BoardRole } from '../../generated/prisma/client.js';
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

/**
 * CRUD досок, колонок и карточек. Все маршруты требуют access-токен (app.authenticate),
 * доступ к конкретной доске проверяет preHandler requireBoardRole.
 */
const boardsRoutes: FastifyPluginAsyncZod = async (app) => {
  app.decorateRequest('boardRole', null);
  app.addHook('onRequest', app.authenticate);
  // Маршруты участников живут в дочернем плагине и наследуют этот onRequest-хук
  await app.register(membersRoutes);

  const canRead = requireBoardRole(READ_ROLES);
  const canWrite = requireBoardRole(WRITE_ROLES);
  const ownerOnly = requireBoardRole(OWNER_ROLES);

  // Колонка и карточка ищутся только внутри доски из URL: чужие id дают 404
  const findColumn = async (boardId: string, columnId: string) => {
    const column = await app.prisma.column.findFirst({
      where: { id: columnId, boardId },
      select: columnSelect,
    });
    if (!column) throw columnNotFound();
    return column;
  };

  const findCard = async (boardId: string, cardId: string) => {
    const card = await app.prisma.card.findFirst({
      where: { id: cardId, column: { boardId } },
      select: cardSelect,
    });
    if (!card) throw cardNotFound();
    return card;
  };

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
      // Доска и членство создателя с ролью owner создаются атомарно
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
      const board = await app.prisma.board.update({
        where: { id: request.params.boardId },
        data: { title: request.body.title },
        select: { id: true, title: true },
      });
      return { ...board, role: roleOf(request) };
    },
  );

  app.delete(
    '/:boardId',
    { preHandler: ownerOnly, schema: { params: boardParams } },
    async (request, reply) => {
      // Колонки, карточки и участники удаляются каскадом
      await app.prisma.board.delete({ where: { id: request.params.boardId } });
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
      const last = await app.prisma.column.findFirst({
        where: { boardId },
        orderBy: { position: 'desc' },
        select: { position: true },
      });
      const column = await app.prisma.column
        .create({
          data: {
            boardId,
            title: request.body.title,
            position: positionAfter(last?.position ?? null),
          },
          select: columnSelect,
        })
        .catch(positionConflict);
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
      await findColumn(boardId, columnId);
      return app.prisma.column.update({
        where: { id: columnId },
        data: { title: request.body.title },
        select: columnSelect,
      });
    },
  );

  app.delete(
    '/:boardId/columns/:columnId',
    { preHandler: canWrite, schema: { params: columnParams } },
    async (request, reply) => {
      const { boardId, columnId } = request.params;
      await findColumn(boardId, columnId);
      // Карточки колонки удаляются каскадом
      await app.prisma.column.delete({ where: { id: columnId } });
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
      await findColumn(boardId, columnId);
      const last = await app.prisma.card.findFirst({
        where: { columnId },
        orderBy: { position: 'desc' },
        select: { position: true },
      });
      const card = await app.prisma.card
        .create({
          data: {
            columnId,
            title: request.body.title,
            position: positionAfter(last?.position ?? null),
          },
          select: cardSelect,
        })
        .catch(positionConflict);
      return reply.status(201).send(card);
    },
  );

  app.get(
    '/:boardId/cards/:cardId',
    { preHandler: canRead, schema: { params: cardParams, response: { 200: cardSchema } } },
    async (request) => findCard(request.params.boardId, request.params.cardId),
  );

  app.patch(
    '/:boardId/cards/:cardId',
    {
      preHandler: canWrite,
      schema: { params: cardParams, body: titleBody, response: { 200: cardSchema } },
    },
    async (request) => {
      const { boardId, cardId } = request.params;
      await findCard(boardId, cardId);
      return app.prisma.card.update({
        where: { id: cardId },
        data: { title: request.body.title },
        select: cardSelect,
      });
    },
  );

  app.delete(
    '/:boardId/cards/:cardId',
    { preHandler: canWrite, schema: { params: cardParams } },
    async (request, reply) => {
      const { boardId, cardId } = request.params;
      await findCard(boardId, cardId);
      await app.prisma.card.delete({ where: { id: cardId } });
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

      await findCard(boardId, cardId);
      await findColumn(boardId, columnId);
      if (afterCardId === cardId || beforeCardId === cardId) {
        throw new HttpError(400, 'A card cannot be its own neighbour');
      }

      const neighbourPosition = async (id: string | null): Promise<string | null> => {
        if (!id) return null;
        const neighbour = await app.prisma.card.findFirst({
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
      const cardsBetween = await app.prisma.card.count({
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

      return app.prisma.card
        .update({
          where: { id: cardId },
          data: { columnId, position: positionBetween(after, before) },
          select: cardSelect,
        })
        .catch(positionConflict);
    },
  );
};

export default boardsRoutes;
