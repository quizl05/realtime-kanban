import rateLimit from '@fastify/rate-limit';
import type { FastifyInstance } from 'fastify';
import fp from 'fastify-plugin';

/**
 * Rate limiting со счётчиками в Redis (общие для всех инстансов API).
 * Глобально выключен: лимиты включаются на маршрутах через config.rateLimit.
 */
async function rateLimitPlugin(app: FastifyInstance): Promise<void> {
  await app.register(rateLimit, {
    global: false,
    redis: app.redis,
    nameSpace: 'rate-limit:',
    // Если Redis недоступен, не блокируем вход полностью: запрос пропускается без лимита
    skipOnError: true,
  });
}

export default fp(rateLimitPlugin, { name: 'rate-limit', dependencies: ['redis'] });
