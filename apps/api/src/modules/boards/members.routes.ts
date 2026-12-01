import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { BoardRole, Prisma } from '../../generated/prisma/client.js';
import { HttpError } from '../../lib/http-error.js';
import { isUniqueViolation } from '../../lib/prisma-errors.js';
import { changeMeta } from '../../realtime/realtime.plugin.js';
import { OWNER_ROLES, READ_ROLES, requireBoardRole } from './board-access.js';
import { bumpVersion } from './board-version.js';
import { boardParams } from './boards.schemas.js';
import { addMemberBody, memberParams, memberSchema, updateMemberBody } from './members.schemas.js';

const memberSelect = {
  role: true,
  user: { select: { id: true, name: true, email: true } },
} as const;

type MemberRow = { role: BoardRole; user: { id: string; name: string; email: string } };

const toMember = ({ role, user }: MemberRow) => ({ ...user, role });

const memberNotFound = () => new HttpError(404, 'Member not found');
const onlyOwner = (action: string) =>
  new HttpError(409, `The only owner of the board cannot ${action}`);

const countOwners = (tx: Prisma.TransactionClient, boardId: string) =>
  tx.boardMember.count({ where: { boardId, role: 'owner' } });

/** Роль пользователя на доске, перечитанная под блокировкой: её могли сменить после preHandler */
async function roleOf(
  tx: Prisma.TransactionClient,
  boardId: string,
  userId: string,
): Promise<BoardRole | null> {
  const member = await tx.boardMember.findUnique({
    where: { boardId_userId: { boardId, userId } },
    select: { role: true },
  });
  return member?.role ?? null;
}

/**
 * Участники доски. Регистрируется внутри boardsRoutes: наследует app.authenticate
 * и декоратор boardRole. Не участник получает 404 от requireBoardRole.
 */
const membersRoutes: FastifyPluginAsyncZod = async (app) => {
  const canRead = requireBoardRole(READ_ROLES);
  const ownerOnly = requireBoardRole(OWNER_ROLES);

  app.get(
    '/:boardId/members',
    {
      preHandler: canRead,
      schema: { params: boardParams, response: { 200: z.array(memberSchema) } },
    },
    async (request) => {
      const members = await app.prisma.boardMember.findMany({
        where: { boardId: request.params.boardId },
        select: memberSelect,
        orderBy: { createdAt: 'asc' },
      });
      return members.map(toMember);
    },
  );

  app.post(
    '/:boardId/members',
    {
      preHandler: ownerOnly,
      schema: { params: boardParams, body: addMemberBody, response: { 201: memberSchema } },
    },
    async (request, reply) => {
      const { boardId } = request.params;
      const user = await app.prisma.user.findUnique({
        where: { email: request.body.email },
        select: { id: true },
      });
      if (!user) throw new HttpError(404, 'No registered user with this email');

      const { version, member } = await app.prisma
        .$transaction(async (tx) => {
          const version = await bumpVersion(tx, boardId);
          const row = await tx.boardMember.create({
            data: { boardId, userId: user.id, role: request.body.role },
            select: memberSelect,
          });
          return { version, member: toMember(row) };
        })
        .catch((error: unknown) => {
          throw isUniqueViolation(error)
            ? new HttpError(409, 'User is already a member of this board')
            : error;
        });
      app.realtime.publish('members:changed', {
        ...changeMeta(request, boardId, version),
        change: 'added',
        member,
      });
      return reply.status(201).send(member);
    },
  );

  app.patch(
    '/:boardId/members/:userId',
    {
      preHandler: ownerOnly,
      schema: { params: memberParams, body: updateMemberBody, response: { 200: memberSchema } },
    },
    async (request) => {
      const { boardId, userId } = request.params;
      const { role } = request.body;

      const { version, member } = await app.prisma.$transaction(async (tx) => {
        const version = await bumpVersion(tx, boardId);
        if ((await roleOf(tx, boardId, request.user.sub)) !== 'owner') {
          throw new HttpError(403, 'Insufficient board role');
        }
        const current = await roleOf(tx, boardId, userId);
        if (!current) throw memberNotFound();
        if (current === 'owner' && role !== 'owner' && (await countOwners(tx, boardId)) === 1) {
          throw onlyOwner('change their role');
        }

        const row = await tx.boardMember.update({
          where: { boardId_userId: { boardId, userId } },
          data: { role },
          select: memberSelect,
        });
        return { version, member: toMember(row) };
      });
      // Сокеты участника остаются в комнате: он получит members:changed и обновит права
      app.realtime.publish('members:changed', {
        ...changeMeta(request, boardId, version),
        change: 'updated',
        member,
      });
      return member;
    },
  );

  app.delete(
    '/:boardId/members/:userId',
    { preHandler: canRead, schema: { params: memberParams } },
    async (request, reply) => {
      const { boardId, userId } = request.params;
      const self = userId === request.user.sub;

      const { version, member } = await app.prisma.$transaction(async (tx) => {
        const version = await bumpVersion(tx, boardId);
        // Себя может удалить любой участник (выйти из доски), других — только owner
        const requesterRole = await roleOf(tx, boardId, request.user.sub);
        if (!requesterRole) throw new HttpError(404, 'Board not found');
        if (!self && requesterRole !== 'owner') {
          throw new HttpError(403, 'Only the owner can remove other members');
        }

        const target = self ? requesterRole : await roleOf(tx, boardId, userId);
        if (!target) throw memberNotFound();
        if (target === 'owner' && (await countOwners(tx, boardId)) === 1) {
          throw onlyOwner('leave it');
        }

        const row = await tx.boardMember.delete({
          where: { boardId_userId: { boardId, userId } },
          select: memberSelect,
        });
        return { version, member: toMember(row) };
      });
      // Удалённый ещё в комнате и получит это событие; сразу после него его сокеты
      // выходят из комнаты, и следующие события доски до него уже не дойдут
      app.realtime.publish('members:changed', {
        ...changeMeta(request, boardId, version),
        change: 'removed',
        member,
      });
      await app.realtime.removeUserFromBoard(boardId, userId);
      return reply.status(204).send();
    },
  );
};

export default membersRoutes;
