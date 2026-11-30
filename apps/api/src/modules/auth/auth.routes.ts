import type { FastifyReply } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { HttpError, unauthorized } from '../../lib/http-error.js';
import {
  authResponseSchema,
  loginBodySchema,
  type PublicUser,
  publicUserSchema,
  registerBodySchema,
} from './auth.schemas.js';
import { hashPassword, verifyPassword } from './password.js';
import {
  type IssuedRefreshToken,
  issueRefreshToken,
  revokeRefreshToken,
  rotateRefreshToken,
} from './refresh-tokens.js';

export const REFRESH_COOKIE = 'refresh_token';
// Cookie уходит только на /auth/*: refresh и logout, остальным маршрутам она не нужна
const REFRESH_COOKIE_PATH = '/auth';

export interface AuthRoutesOptions {
  refreshTokenTtlDays: number;
  rateLimitMax: number;
  /** Secure-флаг cookie: включаем в продакшене (только HTTPS) */
  secureCookies: boolean;
}

const toPublicUser = ({ id, email, name }: PublicUser): PublicUser => ({ id, email, name });

function isUniqueViolation(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'P2002';
}

const authRoutes: FastifyPluginAsyncZod<AuthRoutesOptions> = async (app, opts) => {
  const rateLimit = { max: opts.rateLimitMax, timeWindow: '1 minute' };
  const cookieBase = {
    path: REFRESH_COOKIE_PATH,
    httpOnly: true,
    sameSite: 'lax',
    secure: opts.secureCookies,
  } as const;

  const setRefreshCookie = (reply: FastifyReply, { token, expiresAt }: IssuedRefreshToken) => {
    reply.setCookie(REFRESH_COOKIE, token, { ...cookieBase, expires: expiresAt });
  };

  const startSession = async (reply: FastifyReply, user: PublicUser) => {
    setRefreshCookie(reply, await issueRefreshToken(app.prisma, user.id, opts.refreshTokenTtlDays));
    return { accessToken: app.jwt.sign({ sub: user.id }), user: toPublicUser(user) };
  };

  app.post(
    '/register',
    {
      config: { rateLimit },
      schema: { body: registerBodySchema, response: { 201: authResponseSchema } },
    },
    async (request, reply) => {
      const { email, password, name } = request.body;
      const conflict = new HttpError(409, 'Email is already registered');

      if (await app.prisma.user.findUnique({ where: { email }, select: { id: true } })) {
        throw conflict;
      }
      const passwordHash = await hashPassword(password);
      const user = await app.prisma.user
        .create({ data: { email, name, passwordHash } })
        .catch((error: unknown) => {
          // Гонка двух регистраций с одним email
          throw isUniqueViolation(error) ? conflict : error;
        });

      return reply.status(201).send(await startSession(reply, user));
    },
  );

  app.post(
    '/login',
    {
      config: { rateLimit },
      schema: { body: loginBodySchema, response: { 200: authResponseSchema } },
    },
    async (request, reply) => {
      const { email, password } = request.body;
      const user = await app.prisma.user.findUnique({ where: { email } });

      // Одинаковый ответ для неизвестного email и неверного пароля
      if (!(await verifyPassword(user?.passwordHash ?? null, password)) || !user) {
        throw unauthorized('Invalid email or password');
      }
      return startSession(reply, user);
    },
  );

  app.post(
    '/refresh',
    { schema: { response: { 200: authResponseSchema } } },
    async (request, reply) => {
      const raw = request.cookies[REFRESH_COOKIE];
      if (!raw) throw unauthorized('Refresh token is missing');

      const rotated = await rotateRefreshToken(app.prisma, raw, opts.refreshTokenTtlDays);
      const user = await app.prisma.user.findUnique({ where: { id: rotated.userId } });
      if (!user) throw unauthorized();

      setRefreshCookie(reply, rotated);
      return { accessToken: app.jwt.sign({ sub: user.id }), user: toPublicUser(user) };
    },
  );

  app.post('/logout', async (request, reply) => {
    const raw = request.cookies[REFRESH_COOKIE];
    if (raw) await revokeRefreshToken(app.prisma, raw);
    reply.clearCookie(REFRESH_COOKIE, cookieBase);
    return reply.status(204).send();
  });

  app.get(
    '/me',
    { preHandler: app.authenticate, schema: { response: { 200: publicUserSchema } } },
    async (request) => {
      const user = await app.prisma.user.findUnique({ where: { id: request.user.sub } });
      if (!user) throw unauthorized();
      return toPublicUser(user);
    },
  );
};

export default authRoutes;
