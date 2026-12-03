import { registerSW } from 'virtual:pwa-register';

export interface PwaUpdateState {
  /** Новая версия скачана и ждёт согласия пользователя */
  needRefresh: boolean;
}

export interface PwaUpdater {
  subscribe(listener: () => void): () => void;
  getSnapshot(): PwaUpdateState;
  /** Включить новую версию и перезагрузить страницу */
  update(): Promise<void>;
  /** «Позже»: спрятать уведомление до следующей найденной версии */
  dismiss(): void;
}

/**
 * Регистрирует service worker (vite-plugin-pwa, registerType: 'prompt') и следит, когда
 * появится новая версия. Новая версия сама приложение не подменяет: в IndexedDB может лежать
 * неотправленная очередь операций, поэтому обновляется оно только по кнопке.
 */
export function createPwaUpdater(register: typeof registerSW = registerSW): PwaUpdater {
  let state: PwaUpdateState = { needRefresh: false };
  const listeners = new Set<() => void>();
  const set = (next: PwaUpdateState) => {
    state = next;
    for (const listener of listeners) listener();
  };

  const updateSW = register({
    immediate: true,
    onNeedRefresh: () => set({ needRefresh: true }),
    onRegisterError: (error: unknown) => {
      // Без service worker приложение работает как обычно, просто без офлайн-загрузки
      console.error('Не удалось зарегистрировать service worker', error);
    },
  });

  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getSnapshot: () => state,
    update: () => updateSW(true),
    dismiss: () => set({ needRefresh: false }),
  };
}
