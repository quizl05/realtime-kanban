import { afterEach, describe, expect, it } from 'vitest';
import { type App, buildApp } from '../src/app.js';
import { loadEnv } from '../src/config/env.js';

// Интеграционный тест: нужны Postgres и Redis из docker compose (pnpm docker:up)
describe('GET /health', () => {
  const env = loadEnv();
  let app: App | undefined;

  afterEach(async () => {
    await app?.close();
    app = undefined;
  });

  it('возвращает 200, когда Postgres и Redis доступны', async () => {
    app = buildApp({ env });

    const res = await app.inject({ method: 'GET', url: '/health' });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: 'ok', checks: { postgres: 'up', redis: 'up' } });
  });

  it('возвращает 503 и помечает Postgres как down, если БД недоступна', async () => {
    // На порту 1 никто не слушает: подключение к БД гарантированно падает
    app = buildApp({
      env: { ...env, DATABASE_URL: 'postgresql://kanban:kanban@127.0.0.1:1/kanban' },
    });

    const res = await app.inject({ method: 'GET', url: '/health' });

    expect(res.statusCode).toBe(503);
    expect(res.json()).toEqual({ status: 'error', checks: { postgres: 'down', redis: 'up' } });
  });
});
