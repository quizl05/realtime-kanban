import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { BoardRole } from '../../generated/prisma/client.js';
import { HttpError } from '../../lib/http-error.js';

declare module 'fastify' {
  interface FastifyRequest {
    /** Роль текущего пользователя на доске из params.boardId (ставит requireBoardRole) */
    boardRole: BoardRole | null;
  }
}

export const READ_ROLES: readonly BoardRole[] = ['owner', 'editor', 'viewer'];
export const WRITE_ROLES: readonly BoardRole[] = ['owner', 'editor'];
export const OWNER_ROLES: readonly BoardRole[] = ['owner'];

export const boardNotFound = () => new HttpError(404, 'Board not found', 'BOARD_NOT_FOUND');
export const insufficientRole = (message = 'Insufficient board role') =>
  new HttpError(403, message, 'INSUFFICIENT_ROLE');

const boardIdParams = z.object({ boardId: z.uuid() });

/**
 * preHandler-хук: пускает только участников доски с одной из ролей.
 * Не участник получает 404, как будто доски нет: так не раскрываем её существование.
 * Участник без нужной роли получает 403: о доске он и так знает.
 * Ставить после app.authenticate.
 */
export function requireBoardRole(allowed: readonly BoardRole[]) {
  return async function boardRoleGuard(request: FastifyRequest): Promise<void> {
    // params к этому моменту уже провалидированы схемой маршрута
    const { boardId } = boardIdParams.parse(request.params);
    const member = await request.server.prisma.boardMember.findUnique({
      where: { boardId_userId: { boardId, userId: request.user.sub } },
      select: { role: true },
    });

    if (!member) throw boardNotFound();
    if (!allowed.includes(member.role)) throw insufficientRole();
    request.boardRole = member.role;
  };
}
