// Типы интерфейса, которых пока нет в API: участники и присутствие (Этап 2),
// статус синхронизации (Этап 4). Данные доски описаны в api/types.ts.

export interface User {
  id: string;
  name: string;
  fullName: string;
  initials: string;
  /** Цвет пользователя: аватар, курсор, подсветка его правок */
  color: string;
}

export interface Presence {
  userId: string;
  activity: string;
}

export type SyncState =
  | { kind: 'synced'; version: number }
  | { kind: 'syncing' }
  | { kind: 'offline'; queued: number }
  // Статус realtime-соединения (Этап 2); полноценная синхронизация офлайн — Этап 4
  | { kind: 'connecting' }
  | { kind: 'connected' }
  | { kind: 'reconnecting' };
