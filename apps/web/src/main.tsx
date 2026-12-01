import { QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { createBrowserRouter, RouterProvider } from 'react-router';
import { apiClient, createCollabProvider, createRealtimeConnection } from './app/api-client';
import { createQueryClient } from './app/query-client';
import { routes } from './app/routes';
import { AuthProvider } from './auth/AuthProvider';
import { CollabProviderFactory } from './features/card/collab-provider';
import { RealtimeProvider } from './realtime/RealtimeProvider';
import './styles/index.css';

const rootElement = document.getElementById('root');
if (!rootElement) throw new Error('Не найден элемент #root');

const queryClient = createQueryClient();
const router = createBrowserRouter(routes);

createRoot(rootElement).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <AuthProvider client={apiClient}>
        <RealtimeProvider createConnection={createRealtimeConnection}>
          <CollabProviderFactory create={createCollabProvider}>
            <RouterProvider router={router} />
          </CollabProviderFactory>
        </RealtimeProvider>
      </AuthProvider>
    </QueryClientProvider>
  </StrictMode>,
);
