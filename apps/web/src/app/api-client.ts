import { createApiClient } from '../api/client';
import { type CreateConnection, createSocketConnection } from '../realtime/connection';

/** Адрес API: и для HTTP, и для Socket.io */
export const API_URL = import.meta.env.VITE_API_URL ?? 'http://localhost:3000';

/** Единственный клиент API приложения: в нём живёт access-токен текущей вкладки */
export const apiClient = createApiClient({ baseUrl: API_URL });

/** Realtime-соединение к тому же API, с токеном из apiClient */
export const createRealtimeConnection: CreateConnection = (client) =>
  createSocketConnection(API_URL, client);
