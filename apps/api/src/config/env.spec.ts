import { describe, expect, it } from 'vitest';
import { validateEnv } from './env.js';

const valid = {
  DATABASE_URL: 'postgresql://kanban:kanban@localhost:5432/kanban',
  REDIS_URL: 'redis://localhost:6379',
};

describe('validateEnv', () => {
  it('принимает корректные переменные и подставляет значения по умолчанию', () => {
    expect(validateEnv(valid)).toEqual({
      ...valid,
      NODE_ENV: 'development',
      HOST: '127.0.0.1',
      PORT: 3000,
    });
  });

  it('принимает HOST из окружения', () => {
    expect(validateEnv({ ...valid, HOST: '0.0.0.0' }).HOST).toBe('0.0.0.0');
  });

  it('приводит PORT из строки к числу', () => {
    expect(validateEnv({ ...valid, PORT: '4000' }).PORT).toBe(4000);
  });

  it('падает, если нет обязательной переменной', () => {
    expect(() => validateEnv({ REDIS_URL: valid.REDIS_URL })).toThrow(/DATABASE_URL/);
  });

  it('падает на URL с неверным протоколом', () => {
    expect(() => validateEnv({ ...valid, REDIS_URL: 'http://localhost:6379' })).toThrow(
      /REDIS_URL/,
    );
  });
});
