import Fastify, { type FastifyServerOptions } from 'fastify';
import {
  serializerCompiler,
  validatorCompiler,
  type ZodTypeProvider,
} from 'fastify-type-provider-zod';
import collabPlugin, { type CollabOptions } from './collab/collab.plugin.js';
import type { Env } from './config/env.js';
import authRoutes from './modules/auth/auth.routes.js';
import boardsRoutes from './modules/boards/boards.routes.js';
import authPlugin from './plugins/auth.js';
import corsPlugin from './plugins/cors.js';
import errorsPlugin from './plugins/errors.js';
import healthPlugin from './plugins/health.js';
import prismaPlugin from './plugins/prisma.js';
import rateLimitPlugin from './plugins/rate-limit.js';
import redisPlugin from './plugins/redis.js';
import realtimePlugin from './realtime/realtime.plugin.js';

export interface BuildAppOptions {
  env: Env;
  logger?: FastifyServerOptions['logger'];
  /** Настройки коллаб-сервера; тесты укорачивают debounce и подменяют хранилище */
  collab?: Partial<CollabOptions>;
}

/**
 * Собирает приложение без запуска сервера (main.ts слушает порт, тесты используют app.inject).
 * Body / query / params валидируются Zod-схемами из `schema` маршрута.
 */
export function buildApp({ env, logger = false, collab = {} }: BuildAppOptions) {
  // trustProxy: за прокси request.ip берётся из X-Forwarded-For, иначе это адрес самого прокси
  const app = Fastify({ logger, trustProxy: env.TRUST_PROXY }).withTypeProvider<ZodTypeProvider>();

  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

  app.register(errorsPlugin);
  app.register(corsPlugin, { webOrigins: env.WEB_ORIGIN });
  app.register(prismaPlugin, { databaseUrl: env.DATABASE_URL });
  app.register(redisPlugin, { redisUrl: env.REDIS_URL });
  app.register(authPlugin, { jwtSecret: env.JWT_SECRET });
  app.register(realtimePlugin, { webOrigins: env.WEB_ORIGIN });
  app.register(collabPlugin, collab);
  app.register(rateLimitPlugin);
  app.register(healthPlugin);
  app.register(authRoutes, {
    prefix: '/auth',
    refreshTokenTtlDays: env.REFRESH_TOKEN_TTL_DAYS,
    rateLimitMax: env.AUTH_RATE_LIMIT_MAX,
    secureCookies: env.NODE_ENV === 'production',
  });
  app.register(boardsRoutes, { prefix: '/boards' });

  return app;
}

export type App = ReturnType<typeof buildApp>;
