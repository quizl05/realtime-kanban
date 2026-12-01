import cookie from '@fastify/cookie';
import jwt from '@fastify/jwt';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import fp from 'fastify-plugin';
import { unauthorized } from '../lib/http-error.js';

/** Время жизни access-токена */
export const ACCESS_TOKEN_TTL = '15m';

declare module '@fastify/jwt' {
  interface FastifyJWT {
    payload: { sub: string };
    user: { sub: string };
  }
}

declare module 'fastify' {
  interface FastifyInstance {
    /** preHandler-хук: пропускает запрос только с валидным access-токеном в Authorization: Bearer */
    authenticate: (request: FastifyRequest) => Promise<void>;
    /** Проверяет access-токен и возвращает его владельца; иначе 401. Её же использует handshake Socket.io */
    verifyAccessToken: (token: string | null | undefined) => { sub: string };
  }
}

export interface AuthPluginOptions {
  jwtSecret: string;
}

async function authPlugin(app: FastifyInstance, opts: AuthPluginOptions): Promise<void> {
  await app.register(cookie);
  await app.register(jwt, {
    secret: opts.jwtSecret,
    sign: { algorithm: 'HS256', expiresIn: ACCESS_TOKEN_TTL },
    verify: { algorithms: ['HS256'] },
  });

  app.decorate('verifyAccessToken', (token: string | null | undefined) => {
    // Причину (нет токена, истёк, подпись) наружу не раскрываем
    if (!token) throw unauthorized();
    try {
      const { sub } = app.jwt.verify<{ sub: unknown }>(token);
      if (typeof sub !== 'string') throw new Error('Token has no subject');
      return { sub };
    } catch {
      throw unauthorized();
    }
  });

  app.decorate('authenticate', async (request: FastifyRequest) => {
    const header = request.headers.authorization;
    const token = header?.startsWith('Bearer ') ? header.slice('Bearer '.length).trim() : null;
    request.user = app.verifyAccessToken(token);
  });
}

export default fp(authPlugin, { name: 'auth' });
