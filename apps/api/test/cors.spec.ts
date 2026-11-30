import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type App, buildApp } from '../src/app.js';
import { loadEnv } from '../src/config/env.js';

describe('CORS', () => {
  const webOrigin = 'http://web.test:5173';
  let app: App;

  beforeAll(async () => {
    app = buildApp({ env: { ...loadEnv(), WEB_ORIGIN: webOrigin } });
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
        'access-control-request-headers': 'authorization,content-type',
      },
    });

  it('разрешает запросы с cookie только с WEB_ORIGIN', async () => {
    const res = await preflight(webOrigin, 'PATCH');

    expect(res.statusCode).toBe(204);
    expect(res.headers['access-control-allow-origin']).toBe(webOrigin);
    expect(res.headers['access-control-allow-credentials']).toBe('true');
    expect(res.headers['access-control-allow-methods']).toContain('PATCH');
    expect(String(res.headers['access-control-allow-headers']).toLowerCase()).toContain(
      'authorization',
    );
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
