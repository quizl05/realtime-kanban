import { describe, expect, it } from 'vitest';
import { validateEnv } from './env.js';

const valid = {
  DATABASE_URL: 'postgresql://kanban:kanban@localhost:5432/kanban',
  REDIS_URL: 'redis://localhost:6379',
  JWT_SECRET: 'x'.repeat(32),
};

describe('validateEnv', () => {
  it('принимает корректные переменные и подставляет значения по умолчанию', () => {
    expect(validateEnv(valid)).toEqual({
      ...valid,
      NODE_ENV: 'development',
      HOST: '127.0.0.1',
      PORT: 3000,
      TRUST_PROXY: false,
      WEB_ORIGIN: ['http://localhost:5173'],
      REFRESH_TOKEN_TTL_DAYS: 30,
      AUTH_RATE_LIMIT_MAX: 10,
    });
  });

  it('разбирает TRUST_PROXY из строки и падает на мусоре', () => {
    expect(validateEnv({ ...valid, TRUST_PROXY: 'true' }).TRUST_PROXY).toBe(true);
    expect(validateEnv({ ...valid, TRUST_PROXY: 'false' }).TRUST_PROXY).toBe(false);
    expect(() => validateEnv({ ...valid, TRUST_PROXY: 'maybe' })).toThrow(/TRUST_PROXY/);
  });

  it('падает на слишком коротком JWT_SECRET', () => {
    expect(() => validateEnv({ ...valid, JWT_SECRET: 'short' })).toThrow(/JWT_SECRET/);
  });

  it('приводит WEB_ORIGIN к origin и отклоняет не-http адреса', () => {
    expect(validateEnv({ ...valid, WEB_ORIGIN: 'https://kanban.example.com/' }).WEB_ORIGIN).toEqual(
      ['https://kanban.example.com'],
    );
    expect(() => validateEnv({ ...valid, WEB_ORIGIN: 'ftp://example.com' })).toThrow(/WEB_ORIGIN/);
  });

  it('WEB_ORIGIN — список через запятую: пробелы и повторы убираются, мусор отклоняется', () => {
    expect(
      validateEnv({
        ...valid,
        WEB_ORIGIN: ' http://localhost:5173 , http://localhost:4173/,http://localhost:5173 ',
      }).WEB_ORIGIN,
    ).toEqual(['http://localhost:5173', 'http://localhost:4173']);
    expect(() => validateEnv({ ...valid, WEB_ORIGIN: 'http://localhost:5173,not-a-url' })).toThrow(
      /WEB_ORIGIN/,
    );
    expect(() => validateEnv({ ...valid, WEB_ORIGIN: ' , ' })).toThrow(/WEB_ORIGIN/);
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
