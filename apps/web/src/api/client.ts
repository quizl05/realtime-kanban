import type { AuthResponse, ErrorResponse } from './types';

export class ApiError extends Error {
  readonly status: number;
  readonly body: ErrorResponse | null;

  constructor(status: number, body: ErrorResponse | null) {
    super(body?.message ?? `HTTP ${status}`);
    this.name = 'ApiError';
    this.status = status;
    this.body = body;
  }
}

export interface RequestOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  body?: unknown;
  /** false — не подставлять access-токен и не обновлять сессию при 401 (login, register, logout) */
  auth?: boolean;
  signal?: AbortSignal;
  /** Дополнительные заголовки, например X-Op-Id операции из офлайн-очереди */
  headers?: Record<string, string>;
}

export interface ApiClient {
  /** Id этой вкладки: уходит в X-Client-Id, по нему вкладка узнаёт свои realtime-события */
  readonly clientId: string;
  request<T>(path: string, options?: RequestOptions): Promise<T>;
  /** Обновляет access-токен по refresh-cookie. null — сессии нет. Параллельные вызовы делят один запрос */
  refreshSession(): Promise<AuthResponse | null>;
  setAccessToken(token: string | null): void;
  getAccessToken(): string | null;
  /** Вызывается, когда сессию восстановить не удалось (refresh вернул 401) */
  onSessionExpired(listener: () => void): () => void;
}

export interface ApiClientOptions {
  baseUrl: string;
  fetch?: typeof fetch;
  /** По умолчанию новый случайный id: один на вкладку, пока жив этот клиент */
  clientId?: string;
}

const REFRESH_LOCK = 'kanban:auth-refresh';

/**
 * Между вкладками refresh тоже должен идти по одному: refresh-токен одноразовый,
 * и два одновременных запроса с одной cookie сервер сочтёт кражей и отзовёт сессию.
 * Web Locks ставят вкладки в очередь; следующая вкладка отправит уже новую cookie.
 */
function withRefreshLock<T>(fn: () => Promise<T>): Promise<T> {
  if (typeof navigator !== 'undefined' && 'locks' in navigator && navigator.locks) {
    return navigator.locks.request(REFRESH_LOCK, fn);
  }
  return fn();
}

async function readJson(response: Response): Promise<unknown> {
  const text = await response.text();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

async function toApiError(response: Response): Promise<ApiError> {
  return new ApiError(response.status, (await readJson(response)) as ErrorResponse | null);
}

/**
 * HTTP-клиент API. Access-токен живёт только в памяти этого объекта (не в localStorage),
 * refresh-токен — в httpOnly cookie, поэтому все запросы идут с credentials: 'include'.
 */
export function createApiClient({
  baseUrl,
  fetch: fetchFn = fetch,
  clientId = crypto.randomUUID(),
}: ApiClientOptions): ApiClient {
  const root = baseUrl.replace(/\/+$/, '');
  let accessToken: string | null = null;
  let refreshing: Promise<AuthResponse | null> | null = null;
  const expiredListeners = new Set<() => void>();

  const expire = () => {
    accessToken = null;
    for (const listener of expiredListeners) listener();
  };

  async function doRefresh(): Promise<AuthResponse | null> {
    const response = await fetchFn(`${root}/auth/refresh`, {
      method: 'POST',
      credentials: 'include',
    });
    if (response.status === 401) {
      accessToken = null;
      return null;
    }
    if (!response.ok) throw await toApiError(response);
    const session = (await response.json()) as AuthResponse;
    accessToken = session.accessToken;
    return session;
  }

  function refreshSession(): Promise<AuthResponse | null> {
    refreshing ??= withRefreshLock(doRefresh).finally(() => {
      refreshing = null;
    });
    return refreshing;
  }

  function send(path: string, options: RequestOptions, token: string | null): Promise<Response> {
    const headers: Record<string, string> = { ...options.headers, 'x-client-id': clientId };
    const init: RequestInit = { method: options.method ?? 'GET', credentials: 'include', headers };
    if (options.body !== undefined) {
      headers['content-type'] = 'application/json';
      init.body = JSON.stringify(options.body);
    }
    if (token) headers.authorization = `Bearer ${token}`;
    if (options.signal) init.signal = options.signal;
    return fetchFn(`${root}${path}`, init);
  }

  async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
    const auth = options.auth ?? true;
    const tokenUsed = auth ? accessToken : null;
    let response = await send(path, options, tokenUsed);

    if (response.status === 401 && auth) {
      // Если токен уже обновил параллельный запрос, просто повторяем с новым
      const fresh =
        accessToken && accessToken !== tokenUsed
          ? accessToken
          : ((await refreshSession())?.accessToken ?? null);
      if (!fresh) {
        expire();
        throw await toApiError(response);
      }
      response = await send(path, options, fresh);
      if (response.status === 401) expire();
    }

    if (!response.ok) throw await toApiError(response);
    return (await readJson(response)) as T;
  }

  return {
    clientId,
    request,
    refreshSession,
    setAccessToken: (token) => {
      accessToken = token;
    },
    getAccessToken: () => accessToken,
    onSessionExpired: (listener) => {
      expiredListeners.add(listener);
      return () => expiredListeners.delete(listener);
    },
  };
}
