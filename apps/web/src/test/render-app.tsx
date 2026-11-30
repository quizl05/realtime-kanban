import { QueryClientProvider } from '@tanstack/react-query';
import { render } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { createApiClient } from '../api/client';
import { createQueryClient } from '../app/query-client';
import { routes } from '../app/routes';
import { AuthProvider } from '../auth/AuthProvider';
import { API_URL } from './fake-api';

/** Рендерит приложение целиком (маршруты, авторизация, Query) с подменённым fetch */
export function renderApp(path: string, fetchFn: typeof fetch) {
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  const client = createApiClient({ baseUrl: API_URL, fetch: fetchFn });
  render(
    <QueryClientProvider client={createQueryClient()}>
      <AuthProvider client={client}>
        <RouterProvider router={router} />
      </AuthProvider>
    </QueryClientProvider>,
  );
  return { router, client };
}
