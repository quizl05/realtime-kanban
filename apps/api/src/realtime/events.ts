import { z } from 'zod';
import { cardSchema, columnSchema } from '../modules/boards/boards.schemas.js';
import { memberSchema } from '../modules/boards/members.schemas.js';

/**
 * Контракт realtime-событий доски: названия, полезная нагрузка и ответы на команды клиента.
 * Единственное место, где он описан; фронт повторяет типы в apps/web/src/realtime/events.ts.
 */

/** Общие поля каждого события об изменении доски */
const changeBase = z.object({
  boardId: z.uuid(),
  /** Версия доски после этого изменения: ровно на 1 больше предыдущей */
  version: z.number().int().positive(),
  /** Кто сделал изменение */
  actorId: z.uuid(),
  /** X-Client-Id запроса, по которому клиент узнаёт свои собственные события */
  originClientId: z.string().nullable(),
});

export const boardEventSchemas = {
  'card:created': changeBase.extend({ card: cardSchema }),
  'card:updated': changeBase.extend({ card: cardSchema }),
  'card:moved': changeBase.extend({ card: cardSchema }),
  'card:deleted': changeBase.extend({ cardId: z.uuid() }),
  'column:created': changeBase.extend({ column: columnSchema }),
  'column:updated': changeBase.extend({ column: columnSchema }),
  /** Карточки колонки удаляются вместе с ней */
  'column:deleted': changeBase.extend({ columnId: z.uuid() }),
  'board:updated': changeBase.extend({ board: z.object({ id: z.uuid(), title: z.string() }) }),
  'board:deleted': changeBase,
  'members:changed': changeBase.extend({
    change: z.enum(['added', 'updated', 'removed']),
    member: memberSchema,
  }),
} as const;

export type BoardEventName = keyof typeof boardEventSchemas;
export type BoardEventPayload<E extends BoardEventName> = z.infer<(typeof boardEventSchemas)[E]>;

/** Событие вместе с именем: для подписчиков внутри сервера (коллаб-сервер) */
export type BoardEvent = {
  [E in BoardEventName]: { type: E; payload: BoardEventPayload<E> };
}[BoardEventName];

export const presenceUserSchema = z.object({ id: z.uuid(), name: z.string() });
export type PresenceUser = z.infer<typeof presenceUserSchema>;

/** Кто сейчас на доске; пользователь с несколькими вкладками встречается один раз */
export const presenceUpdateSchema = z.object({
  boardId: z.uuid(),
  users: z.array(presenceUserSchema),
});

// — команды клиента —

export const boardRefSchema = z.object({ boardId: z.uuid() });

export type JoinAck =
  | { ok: true; version: number; presence: PresenceUser[] }
  | { ok: false; error: { code: 'NOT_FOUND' | 'BAD_REQUEST' | 'INTERNAL'; message: string } };

export type LeaveAck =
  { ok: true } | { ok: false; error: { code: 'BAD_REQUEST'; message: string } };

/** Ответ на join чужой и несуществующей доски одинаковый: не раскрываем её существование */
export const boardNotFoundAck: JoinAck = {
  ok: false,
  error: { code: 'NOT_FOUND', message: 'Board not found' },
};

// — типы Socket.io —

type BoardEventHandlers = {
  [E in BoardEventName]: (payload: BoardEventPayload<E>) => void;
};

export interface ServerToClientEvents extends BoardEventHandlers {
  'presence:update': (payload: z.infer<typeof presenceUpdateSchema>) => void;
}

export interface ClientToServerEvents {
  'board:join': (payload: unknown, ack: (response: JoinAck) => void) => void;
  'board:leave': (payload: unknown, ack?: (response: LeaveAck) => void) => void;
}

/** Событий между инстансами пока нет: Redis adapter появится на Этапе 5 */
export type InterServerEvents = Record<string, never>;

export interface SocketData {
  userId: string;
  name: string;
  /** Доски, в комнатах которых сейчас этот сокет */
  boards: Set<string>;
}
