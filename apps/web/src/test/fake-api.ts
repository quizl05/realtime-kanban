import { vi } from 'vitest';
import type { AuthResponse, PublicUser } from '../api/types';

export interface FakeRequest {
  method: string;
  path: string;
  /** Параметры строки запроса (since у дельты) */
  query: URLSearchParams;
  /** Заголовки запроса (X-Op-Id, X-Client-Id) */
  headers: Headers;
  authorization: string | null;
  credentials: RequestCredentials | undefined;
  body: unknown;
}

type Handler = (request: FakeRequest) => Response | Promise<Response>;

export const API_URL = 'http://api.test';

export const testUser: PublicUser = { id: 'user-1', email: 'anya@example.com', name: 'Аня' };

export const session = (accessToken: string): AuthResponse => ({ accessToken, user: testUser });

export function json(status: number, body?: unknown): Response {
  return new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

/** Подменяет fetch: запоминает запросы и отвечает через handler */
export function createFakeFetch(handler: Handler) {
  const requests: FakeRequest[] = [];
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const headers = new Headers(init?.headers);
    const request: FakeRequest = {
      method: init?.method ?? 'GET',
      path: url.pathname,
      query: url.searchParams,
      headers,
      authorization: headers.get('authorization'),
      credentials: init?.credentials,
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
    };
    requests.push(request);
    return handler(request);
  });
  return {
    fetch: fetchMock as unknown as typeof fetch,
    requests,
    count: (method: string, path: string) =>
      requests.filter((r) => r.method === method && r.path === path).length,
  };
}

/** Промис, который резолвится вручную: для управления порядком ответов в тестах гонок */
export function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}
