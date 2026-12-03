import { QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { createBrowserRouter, RouterProvider } from 'react-router';
import { API_URL, apiClient, createRealtimeConnection } from './app/api-client';
import { createQueryClient } from './app/query-client';
import { routes } from './app/routes';
import { AuthProvider } from './auth/AuthProvider';
import { CollabSettingsProvider, collabUrl } from './features/card/collab-provider';
import { ConnectivityProvider } from './offline/connectivity';
import { OfflineCacheSync } from './offline/OfflineCacheSync';
import { OfflineStore } from './offline/offline-store';
import { OfflineStoreProvider } from './offline/OfflineProvider';
import { OpQueueProvider } from './offline/OpQueueProvider';
import { createPwaUpdater } from './pwa/pwa-update';
import { PwaUpdateNotice } from './pwa/UpdateNotice';
import { deleteIndexedDb, indexedDbStorage } from './offline/storage';
import { RealtimeProvider } from './realtime/RealtimeProvider';
// Шрифт Archivo с собственного origin: попадает в предкэш, внешних запросов нет
import '@fontsource-variable/archivo';
import './styles/index.css';

const rootElement = document.getElementById('root');
if (!rootElement) throw new Error('Не найден элемент #root');

const queryClient = createQueryClient();
const router = createBrowserRouter(routes);
const offlineStore = new OfflineStore({
  storage: indexedDbStorage(),
  deleteDatabase: deleteIndexedDb,
});
const collabSettings = { url: collabUrl(API_URL) };
// Service worker только в production-сборке: в pnpm dev он мешал бы разработке
const pwaUpdater = import.meta.env.PROD ? createPwaUpdater() : null;

createRoot(rootElement).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <OfflineStoreProvider store={offlineStore}>
        <AuthProvider client={apiClient}>
          <OfflineCacheSync>
            <RealtimeProvider createConnection={createRealtimeConnection}>
              <ConnectivityProvider>
                <OpQueueProvider>
                  <CollabSettingsProvider settings={collabSettings}>
                    <RouterProvider router={router} />
                  </CollabSettingsProvider>
                  {pwaUpdater && <PwaUpdateNotice updater={pwaUpdater} />}
                </OpQueueProvider>
              </ConnectivityProvider>
            </RealtimeProvider>
          </OfflineCacheSync>
        </AuthProvider>
      </OfflineStoreProvider>
    </QueryClientProvider>
  </StrictMode>,
);
