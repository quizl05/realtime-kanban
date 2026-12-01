import { createStore, del, get, set } from 'idb-keyval';

/** Асинхронное хранилище строк: IndexedDB в приложении, Map в тестах */
export interface KeyValueStorage {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
}

/** IndexedDB через idb-keyval: база kanban-offline, хранилище kv */
export function indexedDbStorage(): KeyValueStorage {
  const store = createStore('kanban-offline', 'kv');
  return {
    getItem: async (key) => (await get<string>(key, store)) ?? null,
    setItem: (key, value) => set(key, value, store),
    removeItem: (key) => del(key, store),
  };
}

/** Удаляет базу IndexedDB целиком (так хранит документы y-indexeddb) */
export function deleteIndexedDb(name: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.deleteDatabase(name);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error ?? new Error(`Не удалось удалить базу ${name}`));
    // База ещё открыта (панель закрывается): удаление завершится, когда её закроют
    request.onblocked = () => resolve();
  });
}

/** Хранилище в памяти для тестов */
export function memoryStorage() {
  const data = new Map<string, string>();
  const storage: KeyValueStorage = {
    getItem: async (key) => data.get(key) ?? null,
    setItem: async (key, value) => {
      data.set(key, value);
    },
    removeItem: async (key) => {
      data.delete(key);
    },
  };
  return { storage, data };
}
