export interface User {
  id: string;
  name: string;
  fullName: string;
  initials: string;
  /** Цвет пользователя: аватар, курсор, подсветка его правок */
  color: string;
}

export interface Card {
  id: string;
  title: string;
  label: string;
  assigneeId: string;
  /** Кто из коллег дописал описание, а вы ещё не видели */
  freshBy: string[];
}

export interface Column {
  id: string;
  title: string;
  cards: Card[];
}

export interface Board {
  id: string;
  title: string;
  workspace: string;
  version: number;
  columns: Column[];
  users: Record<string, User>;
  /** Пользователи, которые сейчас на доске, вместе с их занятием */
  presence: { userId: string; activity: string }[];
}

export type SyncState =
  { kind: 'synced'; version: number } | { kind: 'syncing' } | { kind: 'offline'; queued: number };
