import type { FastifyInstance, FastifyRequest } from 'fastify';
import fp from 'fastify-plugin';
import { Server, type Socket } from 'socket.io';
import { HttpError } from '../lib/http-error.js';
import {
  type BoardEvent,
  type BoardEventName,
  type BoardEventPayload,
  boardEventSchemas,
  boardNotFoundAck,
  boardRefSchema,
  type ClientToServerEvents,
  type InterServerEvents,
  type ServerToClientEvents,
  type SocketData,
} from './events.js';
import { InMemoryPresenceStore, type PresenceStore } from './presence.js';

type RealtimeServer = Server<
  ClientToServerEvents,
  ServerToClientEvents,
  InterServerEvents,
  SocketData
>;
type RealtimeSocket = Socket<
  ClientToServerEvents,
  ServerToClientEvents,
  InterServerEvents,
  SocketData
>;

export interface Realtime {
  /**
   * Отправляет событие всем сокетам в комнате доски. Вызывать только после коммита
   * транзакции: иначе клиент может получить изменение, которое потом откатится.
   */
  publish<E extends BoardEventName>(event: E, payload: BoardEventPayload<E>): void;
  /** Выводит все сокеты пользователя из комнаты доски и снимает его с присутствия */
  removeUserFromBoard(boardId: string, userId: string): Promise<void>;
  /** Доску удалили: все выходят из комнаты */
  closeBoard(boardId: string): Promise<void>;
  /**
   * Подписка на события доски внутри сервера (после коммита, вместе с рассылкой клиентам).
   * Так коллаб-сервер узнаёт об удалении участников и карточек без опроса базы.
   */
  onEvent(listener: (event: BoardEvent) => void): () => void;
}

declare module 'fastify' {
  interface FastifyInstance {
    io: RealtimeServer;
    realtime: Realtime;
  }
}

export interface RealtimePluginOptions {
  webOrigin: string;
  presence?: PresenceStore;
}

export const boardRoom = (boardId: string) => `board:${boardId}`;
const userRoom = (userId: string) => `user:${userId}`;

const MAX_CLIENT_ID_LENGTH = 100;

/** X-Client-Id запроса: по нему вкладка узнаёт свои события. Мусор превращаем в null */
export function clientIdOf(request: FastifyRequest): string | null {
  const value = request.headers['x-client-id'];
  if (typeof value !== 'string') return null;
  const id = value.trim();
  return id && id.length <= MAX_CLIENT_ID_LENGTH ? id : null;
}

/** Общие поля события об изменении: кто, с какой вкладки, какая теперь версия */
export function changeMeta(request: FastifyRequest, boardId: string, version: number) {
  return { boardId, version, actorId: request.user.sub, originClientId: clientIdOf(request) };
}

/**
 * Socket.io поверх HTTP-сервера Fastify. Подключение только с access-токеном в auth.token,
 * события доски идут в комнату board:<id>, куда пускают только участников.
 */
async function realtimePlugin(app: FastifyInstance, opts: RealtimePluginOptions): Promise<void> {
  const io: RealtimeServer = new Server(app.server, {
    cors: { origin: opts.webOrigin, credentials: true },
    serveClient: false,
  });
  const presence = opts.presence ?? new InMemoryPresenceStore();
  const eventListeners = new Set<(event: BoardEvent) => void>();

  const broadcastPresence = async (boardId: string, except?: RealtimeSocket) => {
    const users = await presence.list(boardId);
    const target = except ? except.to(boardRoom(boardId)) : io.to(boardRoom(boardId));
    target.emit('presence:update', { boardId, users });
  };

  const leaveBoard = async (socket: RealtimeSocket, boardId: string) => {
    await socket.leave(boardRoom(boardId));
    socket.data.boards.delete(boardId);
    const { changed } = await presence.leave(boardId, socket.data.userId, socket.id);
    if (changed) await broadcastPresence(boardId);
  };

  // Handshake: тот же токен и та же проверка, что у app.authenticate для HTTP
  io.use((socket, next) => {
    const { token } = socket.handshake.auth as { token?: unknown };
    let userId: string;
    try {
      userId = app.verifyAccessToken(typeof token === 'string' ? token : null).sub;
    } catch {
      const error = new Error('Unauthorized') as Error & { data?: unknown };
      error.data = { code: 'UNAUTHORIZED', message: 'Access token is missing, invalid or expired' };
      return next(error);
    }
    app.prisma.user
      .findUnique({ where: { id: userId }, select: { name: true } })
      .then((user) => {
        if (!user) throw new HttpError(401, 'Unauthorized');
        socket.data.userId = userId;
        socket.data.name = user.name;
        socket.data.boards = new Set();
        next();
      })
      .catch((error: unknown) => {
        if (!(error instanceof HttpError)) app.log.error({ err: error }, 'socket handshake failed');
        next(new Error(error instanceof HttpError ? 'Unauthorized' : 'Internal server error'));
      });
  });

  io.on('connection', (socket) => {
    // Личная комната: через неё находим все вкладки пользователя
    void socket.join(userRoom(socket.data.userId));

    socket.on('board:join', async (payload, ack) => {
      if (typeof ack !== 'function') return;
      const parsed = boardRefSchema.safeParse(payload);
      if (!parsed.success) {
        return ack({
          ok: false,
          error: { code: 'BAD_REQUEST', message: 'boardId must be a UUID' },
        });
      }
      const { boardId } = parsed.data;
      try {
        const member = await app.prisma.boardMember.findUnique({
          where: { boardId_userId: { boardId, userId: socket.data.userId } },
          select: { role: true },
        });
        if (!member) return ack(boardNotFoundAck);

        // Сначала входим в комнату, потом читаем версию: событие между ними клиент получит,
        // а не пропустит (дубликат с версией не больше известной он просто отбросит)
        await socket.join(boardRoom(boardId));
        socket.data.boards.add(boardId);
        const board = await app.prisma.board.findUnique({
          where: { id: boardId },
          select: { version: true },
        });
        if (!board) {
          await socket.leave(boardRoom(boardId));
          socket.data.boards.delete(boardId);
          return ack(boardNotFoundAck);
        }

        const { changed } = await presence.join(
          boardId,
          { id: socket.data.userId, name: socket.data.name },
          socket.id,
        );
        ack({ ok: true, version: board.version, presence: await presence.list(boardId) });
        if (changed) await broadcastPresence(boardId, socket);
      } catch (error) {
        app.log.error({ err: error }, 'board:join failed');
        ack({ ok: false, error: { code: 'INTERNAL', message: 'Internal server error' } });
      }
    });

    socket.on('board:leave', async (payload, ack) => {
      const parsed = boardRefSchema.safeParse(payload);
      if (!parsed.success) {
        ack?.({ ok: false, error: { code: 'BAD_REQUEST', message: 'boardId must be a UUID' } });
        return;
      }
      await leaveBoard(socket, parsed.data.boardId);
      ack?.({ ok: true });
    });

    socket.on('disconnecting', () => {
      for (const boardId of socket.data.boards) void leaveBoard(socket, boardId);
    });
  });

  const realtime: Realtime = {
    publish(event, payload) {
      const result = boardEventSchemas[event].safeParse(payload);
      if (!result.success) {
        // Запись уже закоммичена, поэтому не роняем запрос: это ошибка в коде, а не у клиента
        app.log.error({ event, issues: result.error.issues }, 'invalid realtime event payload');
        return;
      }
      const room = io.to(boardRoom(payload.boardId));
      (room.emit as (event: string, payload: unknown) => boolean)(event, result.data);
      for (const listener of eventListeners) {
        try {
          listener({ type: event, payload: result.data } as BoardEvent);
        } catch (error) {
          app.log.error({ err: error, event }, 'board event listener failed');
        }
      }
    },

    onEvent(listener) {
      eventListeners.add(listener);
      return () => eventListeners.delete(listener);
    },

    async removeUserFromBoard(boardId, userId) {
      io.in(userRoom(userId)).socketsLeave(boardRoom(boardId));
      const { changed } = await presence.removeUser(boardId, userId);
      if (changed) await broadcastPresence(boardId);
    },

    async closeBoard(boardId) {
      io.in(boardRoom(boardId)).socketsLeave(boardRoom(boardId));
      await presence.clearBoard(boardId);
    },
  };

  app.decorate('io', io);
  app.decorate('realtime', realtime);

  // Открытые WebSocket-соединения не дают HTTP-серверу закрыться: рвём их до server.close.
  // io.close() здесь не подходит: он сам закрывает HTTP-сервер, который закрывает Fastify
  app.addHook('preClose', async () => {
    io.disconnectSockets(true);
    io.engine.close();
  });
}

export default fp(realtimePlugin, { name: 'realtime', dependencies: ['auth', 'prisma'] });
