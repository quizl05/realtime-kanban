import type { FastifyBaseLogger } from 'fastify';
import fp from 'fastify-plugin';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';

const CHECK_TIMEOUT_MS = 2000;

const dependencyStatus = z.enum(['up', 'down']);

export const healthResponseSchema = z.object({
  status: z.enum(['ok', 'error']),
  checks: z.object({
    postgres: dependencyStatus,
    redis: dependencyStatus,
  }),
});

export type HealthResponse = z.infer<typeof healthResponseSchema>;
type DependencyStatus = z.infer<typeof dependencyStatus>;

async function probe(
  name: string,
  fn: () => Promise<unknown>,
  log: FastifyBaseLogger,
): Promise<DependencyStatus> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`timeout ${CHECK_TIMEOUT_MS}ms`)), CHECK_TIMEOUT_MS);
  });
  try {
    await Promise.race([fn(), timeout]);
    return 'up';
  } catch (error) {
    log.warn({ err: error }, `${name} недоступен`);
    return 'down';
  } finally {
    clearTimeout(timer);
  }
}

const healthPlugin: FastifyPluginAsyncZod = async (app) => {
  app.get(
    '/health',
    {
      schema: {
        response: { 200: healthResponseSchema, 503: healthResponseSchema },
      },
    },
    async (request, reply) => {
      const [postgres, redis] = await Promise.all([
        probe('postgres', () => app.prisma.$queryRaw`SELECT 1`, request.log),
        probe('redis', () => app.redis.ping(), request.log),
      ]);
      const ok = postgres === 'up' && redis === 'up';
      return reply
        .status(ok ? 200 : 503)
        .send({ status: ok ? 'ok' : 'error', checks: { postgres, redis } });
    },
  );
};

export default fp(healthPlugin, { name: 'health', dependencies: ['prisma', 'redis'] });
