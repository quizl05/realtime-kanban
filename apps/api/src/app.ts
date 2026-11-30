import Fastify, { type FastifyServerOptions } from 'fastify';
import {
  serializerCompiler,
  validatorCompiler,
  type ZodTypeProvider,
} from 'fastify-type-provider-zod';
import type { Env } from './config/env.js';
import errorsPlugin from './plugins/errors.js';
import healthPlugin from './plugins/health.js';
import prismaPlugin from './plugins/prisma.js';
import redisPlugin from './plugins/redis.js';

export interface BuildAppOptions {
  env: Env;
  logger?: FastifyServerOptions['logger'];
}

/**
 * Собирает приложение без запуска сервера (main.ts слушает порт, тесты используют app.inject).
 * Body / query / params валидируются Zod-схемами из `schema` маршрута.
 */
export function buildApp({ env, logger = false }: BuildAppOptions) {
  const app = Fastify({ logger }).withTypeProvider<ZodTypeProvider>();

  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

  app.register(errorsPlugin);
  app.register(prismaPlugin, { databaseUrl: env.DATABASE_URL });
  app.register(redisPlugin, { redisUrl: env.REDIS_URL });
  app.register(healthPlugin);

  return app;
}

export type App = ReturnType<typeof buildApp>;
