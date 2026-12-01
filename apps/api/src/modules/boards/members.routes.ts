import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { BoardRole, Prisma } from '../../generated/prisma/client.js';
import { HttpError } from '../../lib/http-error.js';
import { isUniqueViolation } from '../../lib/prisma-errors.js';
import {
  boardNotFound,
  insufficientRole,
  OWNER_ROLES,
  READ_ROLES,
  requireBoardRole,
} from './board-access.js';
import { plainActor, runBoardWrite, sendOutcome } from './board-write.js';
import { boardParams } from './boards.schemas.js';
import { addMemberBody, memberParams, memberSchema, updateMemberBody } from './members.schemas.js';

const memberSelect = {
  role: true,
  user: { select: { id: true, name: true, email: true } },
} as const;

type MemberRow = { role: BoardRole; user: { id: string; name: string; email: string } };

const toMember = ({ role, user }: MemberRow) => ({ ...user, role });

const memberNotFound = () => new HttpError(404, 'Member not found', 'MEMBER_NOT_FOUND');
const onlyOwner = (action: string) =>
  new HttpError(409, `The only owner of the board cannot ${action}`, 'LAST_OWNER');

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
 * Записи идут через runBoardWrite (версия, журнал, событие после коммита); X-Op-Id здесь
 * не учитывается: офлайн-очередь участников не меняет.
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
      if (!user) throw new HttpError(404, 'No registered user with this email', 'USER_NOT_FOUND');

      const outcome = await runBoardWrite(
        app,
        plainActor(request),
        boardId,
        async ({ tx, record }) => {
          const row = await tx.boardMember
            .create({
              data: { boardId, userId: user.id, role: request.body.role },
              select: memberSelect,
            })
            .catch((error: unknown) => {
              throw isUniqueViolation(error)
                ? new HttpError(409, 'User is already a member of this board', 'ALREADY_MEMBER')
                : error;
            });
          const member = toMember(row);
          await record('members:changed', { change: 'added', member });
          return { status: 201, body: member };
        },
      );
      return sendOutcome(reply, outcome);
    },
  );

  app.patch(
    '/:boardId/members/:userId',
    {
      preHandler: ownerOnly,
      schema: { params: memberParams, body: updateMemberBody, response: { 200: memberSchema } },
    },
    async (request, reply) => {
      const { boardId, userId } = request.params;
      const { role } = request.body;

      // Сокеты участника остаются в комнате: он получит members:changed и обновит права
      const outcome = await runBoardWrite(
        app,
        plainActor(request),
        boardId,
        async ({ tx, record }) => {
          if ((await roleOf(tx, boardId, request.user.sub)) !== 'owner') {
            throw insufficientRole();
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
          const member = toMember(row);
          await record('members:changed', { change: 'updated', member });
          return { status: 200, body: member };
        },
      );
      return sendOutcome(reply, outcome);
    },
  );

  app.delete(
    '/:boardId/members/:userId',
    { preHandler: canRead, schema: { params: memberParams } },
    async (request, reply) => {
      const { boardId, userId } = request.params;
      const self = userId === request.user.sub;

      const outcome = await runBoardWrite(
        app,
        plainActor(request),
        boardId,
        async ({ tx, record }) => {
          // Себя может удалить любой участник (выйти из доски), других — только owner
          const requesterRole = await roleOf(tx, boardId, request.user.sub);
          if (!requesterRole) throw boardNotFound();
          if (!self && requesterRole !== 'owner') {
            throw insufficientRole('Only the owner can remove other members');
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
          await record('members:changed', { change: 'removed', member: toMember(row) });
          return { status: 204, body: null };
        },
      );
      // Удалённый ещё в комнате и получил это событие; сразу после него его сокеты
      // выходят из комнаты, и следующие события доски до него уже не дойдут
      await app.realtime.removeUserFromBoard(boardId, userId);
      return sendOutcome(reply, outcome);
    },
  );
};

export default membersRoutes;
