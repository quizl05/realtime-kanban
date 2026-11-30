import { Body, Controller, type INestApplication, Post } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { AppModule } from '../src/app.module.js';
import { createZodDto } from '../src/common/validation/zod-dto.js';

class EchoDto extends createZodDto(
  z.object({
    title: z.string().min(1),
    count: z.number().int().nonnegative(),
  }),
) {}

@Controller('test-echo')
class EchoController {
  @Post()
  echo(@Body() body: EchoDto): EchoDto {
    return body;
  }
}

const errorShape = {
  statusCode: expect.any(Number),
  error: expect.any(String),
  message: expect.any(String),
  path: expect.any(String),
  timestamp: expect.any(String),
};

describe('глобальная валидация и единый формат ошибок', () => {
  let app: INestApplication;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
      controllers: [EchoController],
    }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it('пропускает корректное тело и отбрасывает лишние поля', async () => {
    const res = await request(app.getHttpServer())
      .post('/test-echo')
      .send({ title: 'Карточка', count: 2, extra: true });

    expect(res.status).toBe(201);
    expect(res.body).toEqual({ title: 'Карточка', count: 2 });
  });

  it('возвращает 400 с details по каждому невалидному полю', async () => {
    const res = await request(app.getHttpServer())
      .post('/test-echo')
      .send({ title: '', count: -1 });

    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({
      ...errorShape,
      statusCode: 400,
      error: 'Bad Request',
      message: 'Validation failed',
      path: '/test-echo',
    });
    expect(res.body.details).toEqual([
      { path: 'title', message: expect.any(String) },
      { path: 'count', message: expect.any(String) },
    ]);
  });

  it('отвечает в том же формате на битый JSON', async () => {
    const res = await request(app.getHttpServer())
      .post('/test-echo')
      .set('Content-Type', 'application/json')
      .send('{"title":');

    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ ...errorShape, statusCode: 400, error: 'Bad Request' });
  });

  it('отвечает в том же формате на неизвестный маршрут', async () => {
    const res = await request(app.getHttpServer()).get('/no-such-route');

    expect(res.status).toBe(404);
    expect(res.body).toMatchObject({
      ...errorShape,
      statusCode: 404,
      error: 'Not Found',
      path: '/no-such-route',
    });
    expect(res.body).not.toHaveProperty('details');
  });
});
