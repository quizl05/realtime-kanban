import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { type App, buildApp } from '../src/app.js';
import { loadEnv } from '../src/config/env.js';

const echoBody = z.object({
  title: z.string().min(1),
  count: z.number().int().nonnegative(),
});

const errorShape = {
  statusCode: expect.any(Number),
  error: expect.any(String),
  message: expect.any(String),
  path: expect.any(String),
  timestamp: expect.any(String),
};

describe('валидация через Zod и единый формат ошибок', () => {
  let app: App;

  beforeAll(async () => {
    app = buildApp({ env: loadEnv() });
    app.post('/test-echo', { schema: { body: echoBody } }, async (request, reply) => {
      return reply.status(201).send(request.body);
    });
    app.get('/test-boom', async () => {
      throw new Error('секретная деталь');
    });
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
  });

  it('пропускает корректное тело и отбрасывает лишние поля', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/test-echo',
      payload: { title: 'Карточка', count: 2, extra: true },
    });

    expect(res.statusCode).toBe(201);
    expect(res.json()).toEqual({ title: 'Карточка', count: 2 });
  });

  it('возвращает 400 с details по каждому невалидному полю', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/test-echo',
      payload: { title: '', count: -1 },
    });

    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({
      ...errorShape,
      statusCode: 400,
      error: 'Bad Request',
      message: 'Validation failed',
      path: '/test-echo',
    });
    expect(res.json().details).toEqual([
      { path: 'title', message: expect.any(String) },
      { path: 'count', message: expect.any(String) },
    ]);
  });

  it('отвечает в том же формате на битый JSON', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/test-echo',
      headers: { 'content-type': 'application/json' },
      payload: '{"title":',
    });

    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ ...errorShape, statusCode: 400, error: 'Bad Request' });
  });

  it('отвечает в том же формате на неизвестный маршрут', async () => {
    const res = await app.inject({ method: 'GET', url: '/no-such-route' });

    expect(res.statusCode).toBe(404);
    expect(res.json()).toMatchObject({
      ...errorShape,
      statusCode: 404,
      error: 'Not Found',
      path: '/no-such-route',
    });
    expect(res.json()).not.toHaveProperty('details');
  });

  it('скрывает детали непредвиденной ошибки за 500', async () => {
    const res = await app.inject({ method: 'GET', url: '/test-boom' });

    expect(res.statusCode).toBe(500);
    expect(res.json()).toMatchObject({
      ...errorShape,
      statusCode: 500,
      error: 'Internal Server Error',
      message: 'Internal server error',
    });
  });
});
