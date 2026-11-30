import { createApiClient } from '../api/client';

/** Единственный клиент API приложения: в нём живёт access-токен текущей вкладки */
export const apiClient = createApiClient({
  baseUrl: import.meta.env.VITE_API_URL ?? 'http://localhost:3000',
});
