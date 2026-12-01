import type { PresenceUser } from './events.js';

/**
 * Кто сейчас на какой доске. Пользователь считается один раз, сколько бы вкладок
 * (сокетов) у него ни было открыто. На Этапе 5 появится реализация на Redis,
 * чтобы присутствие было общим для нескольких инстансов API.
 */
export interface PresenceStore {
  /** Отмечает сокет на доске; changed — пользователь появился на доске впервые */
  join(boardId: string, user: PresenceUser, socketId: string): Promise<{ changed: boolean }>;
  /** Снимает сокет с доски; changed — у пользователя не осталось сокетов на доске */
  leave(boardId: string, userId: string, socketId: string): Promise<{ changed: boolean }>;
  /** Снимает пользователя с доски целиком (например, его удалили из участников) */
  removeUser(boardId: string, userId: string): Promise<{ changed: boolean }>;
  /** Снимает всех с доски (доску удалили) */
  clearBoard(boardId: string): Promise<void>;
  list(boardId: string): Promise<PresenceUser[]>;
}

interface Entry {
  user: PresenceUser;
  sockets: Set<string>;
}

/** Присутствие в памяти процесса: подходит, пока инстанс API один */
export class InMemoryPresenceStore implements PresenceStore {
  /** boardId → userId → кто и с каких сокетов */
  readonly #boards = new Map<string, Map<string, Entry>>();

  async join(boardId: string, user: PresenceUser, socketId: string) {
    let users = this.#boards.get(boardId);
    if (!users) this.#boards.set(boardId, (users = new Map()));
    const entry = users.get(user.id);
    if (entry) {
      entry.sockets.add(socketId);
      return { changed: false };
    }
    users.set(user.id, { user, sockets: new Set([socketId]) });
    return { changed: true };
  }

  async leave(boardId: string, userId: string, socketId: string) {
    const users = this.#boards.get(boardId);
    const entry = users?.get(userId);
    if (!users || !entry || !entry.sockets.delete(socketId)) return { changed: false };
    if (entry.sockets.size > 0) return { changed: false };
    users.delete(userId);
    if (users.size === 0) this.#boards.delete(boardId);
    return { changed: true };
  }

  async removeUser(boardId: string, userId: string) {
    const users = this.#boards.get(boardId);
    const changed = users?.delete(userId) ?? false;
    if (users?.size === 0) this.#boards.delete(boardId);
    return { changed };
  }

  async clearBoard(boardId: string) {
    this.#boards.delete(boardId);
  }

  async list(boardId: string) {
    return [...(this.#boards.get(boardId)?.values() ?? [])].map((entry) => entry.user);
  }
}
