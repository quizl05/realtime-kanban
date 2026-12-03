import { createAsyncStoragePersister } from '@tanstack/query-async-storage-persister';
import type { Query, QueryClient } from '@tanstack/react-query';
import {
  persistQueryClientRestore,
  persistQueryClientSubscribe,
} from '@tanstack/react-query-persist-client';
import type { PublicUser } from '../api/types';
import type { QueuePersistence, QueueState } from './op-queue';
import type { KeyValueStorage } from './storage';

/**
 * Версия формата офлайн-кэша. Меняйте её, если меняется форма данных в кэше
 * (типы ответов API, ключи запросов): старый кэш тогда отбрасывается, а не ломает приложение.
 */
export const CACHE_BUSTER = 'kanban-offline-v1';

/** Кэш старше недели не восстанавливаем */
const CACHE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

export const queryCacheKey = (userId: string) => `query-cache:${userId}`;
const docsKey = (userId: string) => `ydocs:${userId}`;
/** Очередь офлайн-операций пользователя */
export const opQueueKey = (userId: string) => `op-queue:${userId}`;
const LAST_USER_KEY = 'session:last-user';

/** Имя базы y-indexeddb для описания карточки: своя у каждого пользователя */
export const ydocName = (userId: string, cardId: string) => `kanban:${userId}:card:${cardId}`;

interface DocEntry {
  boardId: string;
  /** В документе есть правки, которые ещё не дошли до сервера */
  dirty: boolean;
}

/** В офлайн-кэш попадают только список досок и сами доски */
function isPersistedQuery(query: Query): boolean {
  const [scope, kind] = query.queryKey;
  return (
    query.state.status === 'success' && scope === 'boards' && (kind === 'list' || kind === 'detail')
  );
}

export interface OfflineStoreOptions {
  storage: KeyValueStorage;
  /** Удаляет базу IndexedDB с Yjs-документом */
  deleteDatabase: (name: string) => Promise<void>;
  /** Как часто сохранять кэш запросов, мс */
  throttleTime?: number;
}

/**
 * Всё, что приложение хранит на устройстве для офлайна:
 * - кэш TanStack Query (списки досок и доски) под ключом query-cache:<userId>;
 * - последний вошедший пользователь (id, email, имя) — чтобы открыть приложение без сети;
 * - реестр Yjs-документов описаний (сами документы лежат в базах y-indexeddb);
 * - очередь офлайн-операций (op-queue:<userId>).
 * Access-токен сюда не попадает никогда.
 */
export class OfflineStore {
  readonly #storage: KeyValueStorage;
  readonly #deleteDatabase: (name: string) => Promise<void>;
  readonly #throttleTime: number;
  /** Пользователи, чей кэш очищен: запоздалые сохранения кэша для них отбрасываются */
  readonly #cleared = new Set<string>();
  /** Операции с реестром документов по очереди: read-modify-write без гонок */
  #queue: Promise<unknown> = Promise.resolve();
  #stopPersisting: (() => void) | null = null;

  constructor({ storage, deleteDatabase, throttleTime = 1000 }: OfflineStoreOptions) {
    this.#storage = storage;
    this.#deleteDatabase = deleteDatabase;
    this.#throttleTime = throttleTime;
  }

  #serial<T>(task: () => Promise<T>): Promise<T> {
    const run = this.#queue.then(task, task);
    this.#queue = run.catch(() => undefined);
    return run;
  }

  // ——— кэш запросов ———

  #persister(userId: string) {
    const key = queryCacheKey(userId);
    const storage = this.#storage;
    const cleared = this.#cleared;
    return createAsyncStoragePersister({
      key,
      throttleTime: this.#throttleTime,
      storage: {
        getItem: (k) => storage.getItem(k),
        // Сохранение, запланированное до выхода, не должно вернуть кэш на диск
        setItem: async (k, value) => {
          if (!cleared.has(userId)) await storage.setItem(k, value);
        },
        removeItem: (k) => storage.removeItem(k),
      },
    });
  }

  /** Восстанавливает кэш пользователя и дальше сохраняет изменения. Возвращает остановку */
  startPersisting(
    queryClient: QueryClient,
    userId: string,
  ): { restored: Promise<void>; stop: () => void } {
    this.#stopPersisting?.();
    this.activateUser(userId);
    const persister = this.#persister(userId);
    const restored = persistQueryClientRestore({
      queryClient,
      persister,
      buster: CACHE_BUSTER,
      maxAge: CACHE_MAX_AGE_MS,
    }).catch(() => undefined);
    const unsubscribe = persistQueryClientSubscribe({
      queryClient,
      persister,
      buster: CACHE_BUSTER,
      dehydrateOptions: { shouldDehydrateQuery: isPersistedQuery },
    });
    const stop = () => {
      unsubscribe();
      if (this.#stopPersisting === stop) this.#stopPersisting = null;
    };
    this.#stopPersisting = stop;
    return { restored, stop };
  }

  /** Пользователь снова вошёл: его данные можно сохранять */
  activateUser(userId: string): void {
    this.#cleared.delete(userId);
  }

  // ——— очередь операций ———

  /** Хранилище очереди пользователя; после выхода запоздалые записи отбрасываются */
  queuePersistence(userId: string): QueuePersistence {
    const key = opQueueKey(userId);
    return {
      load: async (): Promise<QueueState> => {
        try {
          const raw = await this.#storage.getItem(key);
          const value = raw ? (JSON.parse(raw) as Partial<QueueState>) : {};
          return {
            ops: Array.isArray(value.ops) ? value.ops : [],
            notices: Array.isArray(value.notices) ? value.notices : [],
          };
        } catch {
          return { ops: [], notices: [] };
        }
      },
      save: async (state) => {
        if (this.#cleared.has(userId)) return;
        if (state.ops.length === 0 && state.notices.length === 0) {
          await this.#storage.removeItem(key);
        } else {
          await this.#storage.setItem(key, JSON.stringify(state));
        }
      },
    };
  }

  // ——— последний пользователь ———

  async saveLastUser(user: PublicUser): Promise<void> {
    const { id, email, name } = user;
    await this.#storage.setItem(LAST_USER_KEY, JSON.stringify({ id, email, name }));
  }

  async loadLastUser(): Promise<PublicUser | null> {
    try {
      const raw = await this.#storage.getItem(LAST_USER_KEY);
      if (!raw) return null;
      const value = JSON.parse(raw) as Partial<PublicUser>;
      return typeof value.id === 'string' &&
        typeof value.email === 'string' &&
        typeof value.name === 'string'
        ? { id: value.id, email: value.email, name: value.name }
        : null;
    } catch {
      return null;
    }
  }

  // ——— Yjs-документы описаний ———

  async #docs(userId: string): Promise<Record<string, DocEntry>> {
    try {
      const raw = await this.#storage.getItem(docsKey(userId));
      return raw ? (JSON.parse(raw) as Record<string, DocEntry>) : {};
    } catch {
      return {};
    }
  }

  #saveDocs(userId: string, docs: Record<string, DocEntry>) {
    return Object.keys(docs).length > 0
      ? this.#storage.setItem(docsKey(userId), JSON.stringify(docs))
      : this.#storage.removeItem(docsKey(userId));
  }

  registerDoc(userId: string, cardId: string, boardId: string): Promise<void> {
    return this.#serial(async () => {
      const docs = await this.#docs(userId);
      docs[cardId] = { boardId, dirty: docs[cardId]?.dirty ?? false };
      await this.#saveDocs(userId, docs);
    });
  }

  setDocDirty(userId: string, cardId: string, dirty: boolean): Promise<void> {
    return this.#serial(async () => {
      const docs = await this.#docs(userId);
      const entry = docs[cardId];
      if (!entry || entry.dirty === dirty) return;
      entry.dirty = dirty;
      await this.#saveDocs(userId, docs);
    });
  }

  async isDocDirty(userId: string, cardId: string): Promise<boolean> {
    return (await this.#docs(userId))[cardId]?.dirty ?? false;
  }

  /** Удаляет локальное состояние Yjs карточки */
  forgetDoc(userId: string, cardId: string): Promise<void> {
    return this.#serial(async () => {
      const docs = await this.#docs(userId);
      await this.#saveDocs(
        userId,
        Object.fromEntries(Object.entries(docs).filter(([id]) => id !== cardId)),
      );
      await this.#deleteDatabase(ydocName(userId, cardId)).catch(() => undefined);
    });
  }

  /** Доступ к доске потерян: удаляем локальные документы всех её карточек */
  forgetBoardDocs(userId: string, boardId: string): Promise<void> {
    return this.#serial(async () => {
      const docs = await this.#docs(userId);
      const cardIds = Object.keys(docs).filter((cardId) => docs[cardId]?.boardId === boardId);
      await this.#saveDocs(
        userId,
        Object.fromEntries(Object.entries(docs).filter(([id]) => !cardIds.includes(id))),
      );
      await Promise.all(
        cardIds.map((cardId) =>
          this.#deleteDatabase(ydocName(userId, cardId)).catch(() => undefined),
        ),
      );
    });
  }

  /** Выход из аккаунта: весь офлайн-кэш пользователя, включая Yjs-документы и очередь */
  clearUser(userId: string): Promise<void> {
    this.#cleared.add(userId);
    this.#stopPersisting?.();
    return this.#serial(async () => {
      const docs = await this.#docs(userId);
      await Promise.all(
        Object.keys(docs).map((cardId) =>
          this.#deleteDatabase(ydocName(userId, cardId)).catch(() => undefined),
        ),
      );
      await this.#storage.removeItem(docsKey(userId));
      await this.#storage.removeItem(queryCacheKey(userId));
      await this.#storage.removeItem(opQueueKey(userId));
      const last = await this.loadLastUser();
      if (last?.id === userId) await this.#storage.removeItem(LAST_USER_KEY);
    });
  }
}
