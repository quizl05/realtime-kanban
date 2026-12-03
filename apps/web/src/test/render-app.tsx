import { QueryClientProvider } from '@tanstack/react-query';
import { render } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { createApiClient } from '../api/client';
import { createQueryClient } from '../app/query-client';
import { routes } from '../app/routes';
import { AuthProvider } from '../auth/AuthProvider';
import { CollabSettingsProvider } from '../features/card/collab-provider';
import { ConnectivityProvider } from '../offline/connectivity';
import { OfflineCacheSync } from '../offline/OfflineCacheSync';
import { OfflineStore } from '../offline/offline-store';
import { OfflineStoreProvider } from '../offline/OfflineProvider';
import type { OpQueue } from '../offline/op-queue';
import { OpQueueProvider, type OpQueueSettings, useOpQueue } from '../offline/OpQueueProvider';
import { memoryStorage } from '../offline/storage';
import { RealtimeProvider } from '../realtime/RealtimeProvider';
import { API_URL } from './fake-api';
import { createFakeCollab, type FakeCollab } from './fake-collab';
import { createFakeRealtime, type FakeRealtime } from './fake-realtime';

/** Офлайн-хранилище в памяти; deletedDatabases — какие базы Yjs-документов «удалены» */
export function createTestOfflineStore(storage = memoryStorage()) {
  const deletedDatabases: string[] = [];
  const store = new OfflineStore({
    storage: storage.storage,
    deleteDatabase: async (name) => {
      deletedDatabases.push(name);
    },
    throttleTime: 0,
  });
  return { store, data: storage.data, deletedDatabases, storage };
}

export type TestOfflineStore = ReturnType<typeof createTestOfflineStore>;

/**
 * Окружение очереди по умолчанию в тестах: одна «вкладка» без Web Locks и BroadcastChannel,
 * паузы перед повтором — настоящие таймеры (тесты повторов подменяют их явно)
 */
const defaultQueueSettings: OpQueueSettings = { locks: null, channel: () => null };

/** Отдаёт тесту очередь текущего пользователя */
function QueueProbe({ probe }: { probe: { queue: OpQueue | null } }) {
  probe.queue = useOpQueue();
  return null;
}

/** Рендерит приложение целиком (маршруты, авторизация, Query) с подменённым fetch */
export function renderApp(
  path: string,
  fetchFn: typeof fetch,
  realtime: FakeRealtime = createFakeRealtime(),
  collab: FakeCollab = createFakeCollab(),
  offline: TestOfflineStore = createTestOfflineStore(),
  queueSettings: OpQueueSettings = defaultQueueSettings,
) {
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  const client = createApiClient({ baseUrl: API_URL, fetch: fetchFn, clientId: 'this-tab' });
  const queryClient = createQueryClient();
  const probe: { queue: OpQueue | null } = { queue: null };
  const settings = {
    url: 'ws://api.test/collab',
    createProvider: collab.create,
    createPersistence: collab.createPersistence,
  };
  const view = render(
    <QueryClientProvider client={queryClient}>
      <OfflineStoreProvider store={offline.store}>
        <AuthProvider client={client}>
          <OfflineCacheSync>
            <RealtimeProvider createConnection={realtime.create}>
              <ConnectivityProvider>
                <OpQueueProvider settings={queueSettings}>
                  <QueueProbe probe={probe} />
                  <CollabSettingsProvider settings={settings}>
                    <RouterProvider router={router} />
                  </CollabSettingsProvider>
                </OpQueueProvider>
              </ConnectivityProvider>
            </RealtimeProvider>
          </OfflineCacheSync>
        </AuthProvider>
      </OfflineStoreProvider>
    </QueryClientProvider>,
  );
  return {
    router,
    client,
    realtime,
    collab,
    offline,
    queryClient,
    /** Очередь операций (null, пока пользователь не вошёл) */
    queue: () => probe.queue,
    unmount: view.unmount,
  };
}
