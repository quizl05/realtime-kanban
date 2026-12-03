import { describe, expect, it, vi } from 'vitest';
import { API_URL, createFakeFetch, deferred, json, session } from '../test/fake-api';
import { ApiError, createApiClient } from './client';

describe('ApiClient', () => {
  it('ходит с credentials и токеном, а на 401 обновляет сессию и повторяет запрос', async () => {
    const api = createFakeFetch(({ path, authorization }) => {
      if (path === '/auth/refresh') return json(200, session('new-token'));
      return authorization === 'Bearer new-token' ? json(200, ['доска']) : json(401, {});
    });
    const client = createApiClient({ baseUrl: `${API_URL}/`, fetch: api.fetch });
    client.setAccessToken('expired-token');

    await expect(client.request('/boards')).resolves.toEqual(['доска']);

    expect(api.requests.map((r) => [r.method, r.path, r.authorization])).toEqual([
      ['GET', '/boards', 'Bearer expired-token'],
      ['POST', '/auth/refresh', null],
      ['GET', '/boards', 'Bearer new-token'],
    ]);
    expect(api.requests.every((r) => r.credentials === 'include')).toBe(true);
    expect(client.getAccessToken()).toBe('new-token');
    // Токен только в памяти
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);
  });

  it('параллельные запросы с 401 делят один refresh', async () => {
    const refreshReply = deferred<Response>();
    const api = createFakeFetch(({ path, authorization }) => {
      if (path === '/auth/refresh') return refreshReply.promise;
      return authorization === 'Bearer new-token' ? json(200, { path }) : json(401, {});
    });
    const client = createApiClient({ baseUrl: API_URL, fetch: api.fetch });
    client.setAccessToken('expired-token');

    const results = Promise.all(['/a', '/b', '/c'].map((path) => client.request(path)));
    await vi.waitFor(() => expect(api.count('POST', '/auth/refresh')).toBe(1));
    refreshReply.resolve(json(200, session('new-token')));

    await expect(results).resolves.toEqual([{ path: '/a' }, { path: '/b' }, { path: '/c' }]);
    expect(api.count('POST', '/auth/refresh')).toBe(1);
  });

  it('не обновляет сессию повторно, если токен уже обновил другой запрос', async () => {
    const slowReply = deferred<Response>();
    const api = createFakeFetch(({ path, authorization }) => {
      if (path === '/auth/refresh') return json(200, session('new-token'));
      if (authorization === 'Bearer new-token') return json(200, { path });
      // /slow отвечает 401 уже после того, как /fast успел обновить токен
      return path === '/slow' ? slowReply.promise : json(401, {});
    });
    const client = createApiClient({ baseUrl: API_URL, fetch: api.fetch });
    client.setAccessToken('expired-token');

    const slow = client.request('/slow');
    await expect(client.request('/fast')).resolves.toEqual({ path: '/fast' });
    slowReply.resolve(json(401, {}));

    await expect(slow).resolves.toEqual({ path: '/slow' });
    expect(api.count('POST', '/auth/refresh')).toBe(1);
  });

  it('если refresh тоже 401, сообщает об истёкшей сессии и отдаёт ApiError', async () => {
    const api = createFakeFetch(({ path }) =>
      json(401, {
        statusCode: 401,
        error: 'Unauthorized',
        message: path === '/auth/refresh' ? 'Refresh token reuse detected' : 'Unauthorized',
        path,
        timestamp: '2026-12-01T00:00:00.000Z',
      }),
    );
    const client = createApiClient({ baseUrl: API_URL, fetch: api.fetch });
    const onExpired = vi.fn();
    client.onSessionExpired(onExpired);
    client.setAccessToken('expired-token');

    const error = await client.request('/boards').catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 401, message: 'Unauthorized' });
    expect(onExpired).toHaveBeenCalledTimes(1);
    expect(client.getAccessToken()).toBeNull();
    // Повторного запроса с тем же протухшим токеном не было
    expect(api.count('GET', '/boards')).toBe(1);
  });

  it('для запросов с auth: false не подставляет токен и не делает refresh', async () => {
    const api = createFakeFetch(() => json(401, { message: 'Invalid email or password' }));
    const client = createApiClient({ baseUrl: API_URL, fetch: api.fetch });
    client.setAccessToken('some-token');

    await expect(
      client.request('/auth/login', {
        method: 'POST',
        body: { email: 'a@b.c', password: 'secret123' },
        auth: false,
      }),
    ).rejects.toMatchObject({ status: 401, message: 'Invalid email or password' });

    expect(api.requests).toHaveLength(1);
    expect(api.requests).toMatchObject([
      {
        method: 'POST',
        path: '/auth/login',
        authorization: null,
        credentials: 'include',
        body: { email: 'a@b.c', password: 'secret123' },
      },
    ]);
  });
});
