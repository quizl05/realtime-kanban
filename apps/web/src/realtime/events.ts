// Типы realtime-событий. Источник правды — Zod-схемы в apps/api/src/realtime/events.ts,
// здесь повторено то, что нужно фронту.

import type { Card, Column, Member } from '../api/types';

export interface ChangeMeta {
  boardId: string;
  /** Версия доски после изменения: ровно на 1 больше предыдущей */
  version: number;
  actorId: string;
  /** X-Client-Id вкладки, сделавшей изменение */
  originClientId: string | null;
}

export interface BoardEventMap {
  'card:created': ChangeMeta & { card: Card };
  'card:updated': ChangeMeta & { card: Card };
  'card:moved': ChangeMeta & { card: Card };
  'card:deleted': ChangeMeta & { cardId: string };
  'column:created': ChangeMeta & { column: Column };
  'column:updated': ChangeMeta & { column: Column };
  'column:deleted': ChangeMeta & { columnId: string };
  'board:updated': ChangeMeta & { board: { id: string; title: string } };
  'board:deleted': ChangeMeta;
  'members:changed': ChangeMeta & { change: 'added' | 'updated' | 'removed'; member: Member };
}

export type BoardEventName = keyof BoardEventMap;

export const BOARD_EVENT_NAMES = [
  'card:created',
  'card:updated',
  'card:moved',
  'card:deleted',
  'column:created',
  'column:updated',
  'column:deleted',
  'board:updated',
  'board:deleted',
  'members:changed',
] as const satisfies readonly BoardEventName[];

/** Событие вместе с именем: так его удобно класть в очередь и разбирать через switch */
export type BoardEvent = {
  [E in BoardEventName]: { type: E; payload: BoardEventMap[E] };
}[BoardEventName];

export interface PresenceUser {
  id: string;
  name: string;
}

export interface PresenceUpdate {
  boardId: string;
  users: PresenceUser[];
}

export interface ServerEventMap extends BoardEventMap {
  'presence:update': PresenceUpdate;
}

export type JoinAck =
  | { ok: true; version: number; presence: PresenceUser[] }
  | { ok: false; error: { code: 'NOT_FOUND' | 'BAD_REQUEST' | 'INTERNAL'; message: string } };
