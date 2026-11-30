import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type App, buildApp } from '../src/app.js';
import { type Env, loadEnv } from '../src/config/env.js';
import { REFRESH_COOKIE } from '../src/modules/auth/auth.routes.js';
import { hashToken } from '../src/modules/auth/refresh-tokens.js';

// Интеграционный тест: нужны Postgres и Redis из docker compose (pnpm docker:up)

const EMAIL_PREFIX = 'auth-spec-';
const PASSWORD = 'correct horse battery';

const uniqueEmail = () => `${EMAIL_PREFIX}${randomUUID()}@example.com`;
// Свой IP на каждый тест, чтобы счётчики rate limit в Redis не пересекались между тестами и прогонами
const uniqueIp = () => `10.${[0, 0, 0].map(() => Math.floor(Math.random() * 250) + 1).join('.')}`;

const errorShape = {
  statusCode: expect.any(Number),
  error: expect.any(String),
  message: expect.any(String),
  path: expect.any(String),
  timestamp: expect.any(String),
};

interface InjectResponse {
  cookies: { name: string; value: string }[];
}

function refreshCookieOf(res: InjectResponse) {
  const cookie = res.cookies.find((c) => c.name === REFRESH_COOKIE);
  if (!cookie) throw new Error('Нет refresh-cookie в ответе');
  return cookie;
}

describe('авторизация', () => {
  let env: Env;
  let app: App;

  const register = (email = uniqueEmail(), password = PASSWORD) =>
    app.inject({
      method: 'POST',
      url: '/auth/register',
      remoteAddress: uniqueIp(),
      payload: { email, password, name: 'Тестовый пользователь' },
    });

  const login = (email: string, password: string, remoteAddress = uniqueIp()) =>
    app.inject({
      method: 'POST',
      url: '/auth/login',
      remoteAddress,
      payload: { email, password },
    });

  const refresh = (token: string) =>
    app.inject({ method: 'POST', url: '/auth/refresh', cookies: { [REFRESH_COOKIE]: token } });

  beforeAll(async () => {
    env = loadEnv();
    app = buildApp({ env });
    await app.ready();
  });

  afterAll(async () => {
    // Refresh-токены удаляются каскадом вместе с пользователями
    await app.prisma.user.deleteMany({ where: { email: { startsWith: EMAIL_PREFIX } } });
    await app.close();
  });

  describe('POST /auth/register', () => {
    it('создаёт пользователя, выдаёт access-токен и refresh-cookie', async () => {
      const email = uniqueEmail();
      const res = await register(email);

      expect(res.statusCode).toBe(201);
      const body = res.json();
      expect(body).toEqual({
        accessToken: expect.any(String),
        user: { id: expect.any(String), email, name: 'Тестовый пользователь' },
      });
      expect(body.user).not.toHaveProperty('passwordHash');

      const cookie = refreshCookieOf(res);
      expect(cookie).toMatchObject({ httpOnly: true, sameSite: 'Lax', path: '/auth' });
      expect(cookie).not.toHaveProperty('secure');

      // В базе только хеш токена, а пароль захеширован argon2
      const tokens = await app.prisma.refreshToken.findMany({ where: { userId: body.user.id } });
      expect(tokens).toHaveLength(1);
      expect(tokens[0]?.tokenHash).toBe(hashToken(cookie.value));
      expect(tokens[0]?.tokenHash).not.toBe(cookie.value);
      const user = await app.prisma.user.findUniqueOrThrow({ where: { email } });
      expect(user.passwordHash).toMatch(/^\$argon2id\$/);
    });

    it('приводит email к нижнему регистру и отвечает 409 на повторный email', async () => {
      const email = uniqueEmail();
      expect((await register(email.toUpperCase())).json().user.email).toBe(email);

      const res = await register(email);
      expect(res.statusCode).toBe(409);
      expect(res.json()).toMatchObject({ ...errorShape, statusCode: 409, error: 'Conflict' });
    });

    it('валидирует тело через Zod', async () => {
      const res = await app.inject({
        method: 'POST',
        url: '/auth/register',
        remoteAddress: uniqueIp(),
        payload: { email: 'not-an-email', password: 'short', name: '' },
      });

      expect(res.statusCode).toBe(400);
      expect(res.json().details.map((d: { path: string }) => d.path)).toEqual([
        'email',
        'password',
        'name',
      ]);
    });
  });

  describe('POST /auth/login', () => {
    it('входит с верным паролем', async () => {
      const email = uniqueEmail();
      await register(email);

      const res = await login(email, PASSWORD);
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ accessToken: expect.any(String), user: { email } });
      expect(refreshCookieOf(res).value).toEqual(expect.any(String));
    });

    it('отвечает 401 на неверный пароль и неизвестный email одинаково, без cookie', async () => {
      const email = uniqueEmail();
      await register(email);

      const wrongPassword = await login(email, 'wrong password');
      const unknownEmail = await login(uniqueEmail(), PASSWORD);

      for (const res of [wrongPassword, unknownEmail]) {
        expect(res.statusCode).toBe(401);
        expect(res.json()).toMatchObject({
          ...errorShape,
          statusCode: 401,
          message: 'Invalid email or password',
        });
        expect(res.cookies).toHaveLength(0);
      }
    });

    it('ограничивает число попыток с одного IP через Redis (429)', async () => {
      const ip = uniqueIp();
      const email = uniqueEmail();
      const statuses: number[] = [];
      for (let i = 0; i < env.AUTH_RATE_LIMIT_MAX; i += 1) {
        statuses.push((await login(email, 'wrong password', ip)).statusCode);
      }

      expect(statuses.every((s) => s === 401)).toBe(true);
      const blocked = await login(email, 'wrong password', ip);
      expect(blocked.statusCode).toBe(429);
      expect(blocked.headers['retry-after']).toBeDefined();
      expect(blocked.json()).toMatchObject({ ...errorShape, statusCode: 429 });

      // Другой IP не затронут
      expect((await login(email, 'wrong password')).statusCode).toBe(401);
    });
  });

  describe('POST /auth/refresh', () => {
    it('ротирует refresh-токен и выдаёт новый access-токен', async () => {
      const first = refreshCookieOf(await register());

      const res = await refresh(first.value);
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ accessToken: expect.any(String) });

      const second = refreshCookieOf(res);
      expect(second.value).not.toBe(first.value);
      const old = await app.prisma.refreshToken.findUniqueOrThrow({
        where: { tokenHash: hashToken(first.value) },
      });
      expect(old.revokedAt).not.toBeNull();
    });

    it('при повторном использовании старого токена отвечает 401 и отзывает всю цепочку', async () => {
      const first = refreshCookieOf(await register());
      const second = refreshCookieOf(await refresh(first.value));

      const reuse = await refresh(first.value);
      expect(reuse.statusCode).toBe(401);
      expect(reuse.json()).toMatchObject({
        ...errorShape,
        statusCode: 401,
        message: 'Refresh token reuse detected',
      });

      // Новый токен из той же цепочки тоже больше не работает
      expect((await refresh(second.value)).statusCode).toBe(401);
    });

    it('не трогает другие сессии пользователя при краже одной', async () => {
      const email = uniqueEmail();
      const sessionA = refreshCookieOf(await register(email));
      const sessionB = refreshCookieOf(await login(email, PASSWORD));

      await refresh(sessionA.value);
      await refresh(sessionA.value); // повтор: отзывается только цепочка A

      expect((await refresh(sessionB.value)).statusCode).toBe(200);
    });

    it('отвечает 401 без cookie, с неизвестным и с истёкшим токеном', async () => {
      const noCookie = await app.inject({ method: 'POST', url: '/auth/refresh' });
      expect(noCookie.statusCode).toBe(401);

      expect((await refresh('garbage')).statusCode).toBe(401);

      const token = refreshCookieOf(await register()).value;
      await app.prisma.refreshToken.update({
        where: { tokenHash: hashToken(token) },
        data: { expiresAt: new Date(Date.now() - 1000) },
      });
      const expired = await refresh(token);
      expect(expired.statusCode).toBe(401);
      expect(expired.json().message).toBe('Refresh token expired');
    });
  });

  describe('POST /auth/logout', () => {
    it('отзывает refresh-токен и очищает cookie', async () => {
      const token = refreshCookieOf(await register()).value;

      const res = await app.inject({
        method: 'POST',
        url: '/auth/logout',
        cookies: { [REFRESH_COOKIE]: token },
      });
      expect(res.statusCode).toBe(204);
      const cleared = refreshCookieOf(res);
      expect(cleared.value).toBe('');
      expect(cleared).toMatchObject({ path: '/auth' });

      expect((await refresh(token)).statusCode).toBe(401);
    });

    it('отвечает 204 и без cookie', async () => {
      const res = await app.inject({ method: 'POST', url: '/auth/logout' });
      expect(res.statusCode).toBe(204);
    });
  });

  describe('GET /auth/me (защита через preHandler)', () => {
    it('возвращает текущего пользователя по access-токену', async () => {
      const email = uniqueEmail();
      const { accessToken, user } = (await register(email)).json();

      const res = await app.inject({
        method: 'GET',
        url: '/auth/me',
        headers: { authorization: `Bearer ${accessToken}` },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ id: user.id, email, name: 'Тестовый пользователь' });
    });

    it('отвечает 401 без токена, с поддельным и с просроченным токеном', async () => {
      const { user } = (await register()).json();
      const forged = buildApp({ env: { ...env, JWT_SECRET: 'y'.repeat(32) } });
      await forged.ready();
      const forgedToken = forged.jwt.sign({ sub: user.id });
      await forged.close();
      // Подписан «час назад»: срок в 15 минут уже вышел
      const expiredToken = app.jwt.sign(
        { sub: user.id },
        { clockTimestamp: Date.now() - 3_600_000 },
      );
      const expiredPayload = app.jwt.decode<{ exp: number }>(expiredToken);
      expect(expiredPayload?.exp).toBeLessThan(Date.now() / 1000);

      const responses = await Promise.all(
        [undefined, 'Bearer garbage', `Bearer ${forgedToken}`, `Bearer ${expiredToken}`].map(
          (authorization) =>
            app.inject({
              method: 'GET',
              url: '/auth/me',
              headers: authorization ? { authorization } : {},
            }),
        ),
      );
      for (const res of responses) {
        expect(res.statusCode).toBe(401);
        expect(res.json()).toMatchObject({
          ...errorShape,
          statusCode: 401,
          message: 'Unauthorized',
        });
      }
    });

    it('access-токен живёт 15 минут', async () => {
      const { accessToken } = (await register()).json();
      const payload = app.jwt.decode<{ iat: number; exp: number }>(accessToken);
      expect(payload && payload.exp - payload.iat).toBe(15 * 60);
    });
  });

  describe('ответы без внутренних полей', () => {
    const forbidden = [
      'passwordHash',
      'createdAt',
      'updatedAt',
      'tokenHash',
      'familyId',
      '$argon2',
    ];

    function expectPublicOnly(rawBody: string) {
      for (const field of forbidden) expect(rawBody).not.toContain(field);
    }

    it('register, login и me отдают только id, email и name пользователя', async () => {
      const email = uniqueEmail();
      const registered = await register(email);
      const loggedIn = await login(email, PASSWORD);
      const me = await app.inject({
        method: 'GET',
        url: '/auth/me',
        headers: { authorization: `Bearer ${loggedIn.json().accessToken}` },
      });

      for (const res of [registered, loggedIn]) {
        expect(Object.keys(res.json()).sort()).toEqual(['accessToken', 'user']);
        expect(Object.keys(res.json().user).sort()).toEqual(['email', 'id', 'name']);
        expectPublicOnly(res.body);
      }
      expect(Object.keys(me.json()).sort()).toEqual(['email', 'id', 'name']);
      expectPublicOnly(me.body);
    });

    it('access-токен содержит только sub, iat и exp', async () => {
      const { accessToken } = (await register()).json();
      const payload = app.jwt.decode<Record<string, unknown>>(accessToken);
      expect(Object.keys(payload ?? {}).sort()).toEqual(['exp', 'iat', 'sub']);
    });
  });

  describe('длина пароля: от 8 до 128 символов', () => {
    it.each([
      [7, 400],
      [8, 201],
      [128, 201],
      [129, 400],
    ])('register с паролем длиной %i → %i', async (length, status) => {
      const res = await register(uniqueEmail(), 'p'.repeat(length));
      expect(res.statusCode).toBe(status);
      if (status === 400) {
        expect(res.json().details).toEqual([{ path: 'password', message: expect.any(String) }]);
      }
    });

    it.each([7, 129])('login с паролем длиной %i → 400', async (length) => {
      const res = await login(uniqueEmail(), 'p'.repeat(length));
      expect(res.statusCode).toBe(400);
      expect(res.json().details).toEqual([{ path: 'password', message: expect.any(String) }]);
    });
  });

  describe('TRUST_PROXY и rate limit', () => {
    // Все запросы приходят с одного адреса «прокси», клиенты различаются X-Forwarded-For
    async function exhaustAndProbe(trustProxy: boolean) {
      const proxied = buildApp({ env: { ...env, TRUST_PROXY: trustProxy } });
      await proxied.ready();
      const proxyIp = uniqueIp();
      const attempt = (clientIp: string) =>
        proxied.inject({
          method: 'POST',
          url: '/auth/login',
          remoteAddress: proxyIp,
          headers: { 'x-forwarded-for': clientIp },
          payload: { email: uniqueEmail(), password: PASSWORD },
        });
      try {
        const clientA = uniqueIp();
        for (let i = 0; i < env.AUTH_RATE_LIMIT_MAX; i += 1) await attempt(clientA);
        return {
          sameClient: (await attempt(clientA)).statusCode,
          otherClient: (await attempt(uniqueIp())).statusCode,
        };
      } finally {
        await proxied.close();
      }
    }

    it('с TRUST_PROXY=true считает попытки по реальному IP клиента', async () => {
      expect(await exhaustAndProbe(true)).toEqual({ sameClient: 429, otherClient: 401 });
    });

    it('с TRUST_PROXY=false игнорирует X-Forwarded-For и считает по адресу соединения', async () => {
      expect(await exhaustAndProbe(false)).toEqual({ sameClient: 429, otherClient: 429 });
    });
  });

  it('ставит Secure на refresh-cookie в продакшене', async () => {
    const prod = buildApp({ env: { ...env, NODE_ENV: 'production' } });
    await prod.ready();
    try {
      const res = await prod.inject({
        method: 'POST',
        url: '/auth/register',
        remoteAddress: uniqueIp(),
        payload: { email: uniqueEmail(), password: PASSWORD, name: 'Prod' },
      });
      expect(refreshCookieOf(res)).toMatchObject({ secure: true, httpOnly: true, sameSite: 'Lax' });
    } finally {
      await prod.close();
    }
  });
});
