import { QueryClientProvider } from '@tanstack/react-query';
import { render } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { createApiClient } from '../api/client';
import { createQueryClient } from '../app/query-client';
import { routes } from '../app/routes';
import { AuthProvider } from '../auth/AuthProvider';
import { CollabProviderFactory } from '../features/card/collab-provider';
import { RealtimeProvider } from '../realtime/RealtimeProvider';
import { API_URL } from './fake-api';
import { createFakeCollab, type FakeCollab } from './fake-collab';
import { createFakeRealtime, type FakeRealtime } from './fake-realtime';

/** Рендерит приложение целиком (маршруты, авторизация, Query) с подменённым fetch */
export function renderApp(
  path: string,
  fetchFn: typeof fetch,
  realtime: FakeRealtime = createFakeRealtime(),
  collab: FakeCollab = createFakeCollab(),
) {
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  const client = createApiClient({ baseUrl: API_URL, fetch: fetchFn, clientId: 'this-tab' });
  render(
    <QueryClientProvider client={createQueryClient()}>
      <AuthProvider client={client}>
        <RealtimeProvider createConnection={realtime.create}>
          <CollabProviderFactory create={collab.create}>
            <RouterProvider router={router} />
          </CollabProviderFactory>
        </RealtimeProvider>
      </AuthProvider>
    </QueryClientProvider>,
  );
  return { router, client, realtime, collab };
}
