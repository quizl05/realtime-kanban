import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type App, buildApp } from '../src/app.js';
import { loadEnv } from '../src/config/env.js';

describe('CORS', () => {
  const webOrigin = 'http://web.test:5173';
  // vite preview для проверки офлайн-загрузки (pnpm preview:offline)
  const previewOrigin = 'http://web.test:4173';
  let app: App;

  beforeAll(async () => {
    app = buildApp({ env: { ...loadEnv(), WEB_ORIGIN: [webOrigin, previewOrigin] } });
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
  });

  const preflight = (origin: string, method: string) =>
    app.inject({
      method: 'OPTIONS',
      url: '/boards',
      headers: {
        origin,
        'access-control-request-method': method,
        'access-control-request-headers': 'authorization,content-type,x-client-id,x-op-id',
      },
    });

  it('разрешает запросы с cookie только с WEB_ORIGIN', async () => {
    const res = await preflight(webOrigin, 'PATCH');

    expect(res.statusCode).toBe(204);
    expect(res.headers['access-control-allow-origin']).toBe(webOrigin);
    expect(res.headers['access-control-allow-credentials']).toBe('true');
    expect(res.headers['access-control-allow-methods']).toContain('PATCH');
    const allowed = String(res.headers['access-control-allow-headers']).toLowerCase();
    // X-Op-Id нужен офлайн-очереди: без него браузер не отправит ни одну её операцию
    for (const header of ['authorization', 'content-type', 'x-client-id', 'x-op-id']) {
      expect(allowed).toContain(header);
    }
  });

  it('разрешает каждый origin из списка WEB_ORIGIN', async () => {
    const res = await preflight(previewOrigin, 'POST');

    expect(res.statusCode).toBe(204);
    expect(res.headers['access-control-allow-origin']).toBe(previewOrigin);
    expect(res.headers['access-control-allow-credentials']).toBe('true');
  });

  it('добавляет заголовки и к обычным ответам', async () => {
    const res = await app.inject({ method: 'GET', url: '/health', headers: { origin: webOrigin } });
    expect(res.headers['access-control-allow-origin']).toBe(webOrigin);
    expect(res.headers['access-control-allow-credentials']).toBe('true');
  });

  it('не выдаёт разрешение другому origin', async () => {
    const res = await preflight('http://evil.test', 'POST');
    expect(res.headers['access-control-allow-origin']).not.toBe('http://evil.test');
  });
});
