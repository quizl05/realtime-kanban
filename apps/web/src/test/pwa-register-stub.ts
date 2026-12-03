import type { RegisterSWOptions } from 'vite-plugin-pwa/types';

/**
 * Подмена virtual:pwa-register в тестах (alias в vitest.config.ts): настоящий модуль есть
 * только в сборке vite-plugin-pwa. Запоминает регистрации и вызовы обновления.
 */
export const pwaRegister = {
  registrations: [] as RegisterSWOptions[],
  updates: [] as (boolean | undefined)[],
  reset() {
    this.registrations.length = 0;
    this.updates.length = 0;
  },
  /** Как будто service worker скачал новую версию */
  announceUpdate() {
    for (const options of this.registrations) options.onNeedRefresh?.();
  },
};

export function registerSW(options: RegisterSWOptions = {}) {
  pwaRegister.registrations.push(options);
  return async (reloadPage?: boolean) => {
    pwaRegister.updates.push(reloadPage);
  };
}
