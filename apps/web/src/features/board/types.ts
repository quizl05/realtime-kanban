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
  /** Есть соединение, очередь операций доски отправляется */
  | { kind: 'sending' }
  /** Нет соединения; queued — сколько операций доски ждут отправки */
  | { kind: 'offline'; queued: number }
  | { kind: 'connecting' }
  | { kind: 'connected' }
  | { kind: 'reconnecting' };
