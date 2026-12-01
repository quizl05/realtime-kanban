import { createContext, type ReactNode, useContext } from 'react';
import { OfflineStore } from './offline-store';
import { memoryStorage } from './storage';

/** Без провайдера (изолированные тесты компонентов) — хранилище в памяти, которое никуда не пишет */
const fallbackStore = new OfflineStore({
  storage: memoryStorage().storage,
  deleteDatabase: async () => undefined,
});

const OfflineContext = createContext<OfflineStore>(fallbackStore);

export function OfflineStoreProvider({
  store,
  children,
}: {
  store: OfflineStore;
  children: ReactNode;
}) {
  return <OfflineContext.Provider value={store}>{children}</OfflineContext.Provider>;
}

export function useOfflineStore(): OfflineStore {
  return useContext(OfflineContext);
}
