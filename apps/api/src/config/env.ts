import { resolve } from 'node:path';
import { z } from 'zod';

export const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  // 127.0.0.1 — только локально; в контейнере / на хостинге задаём 0.0.0.0
  HOST: z.string().trim().min(1).default('127.0.0.1'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
  REDIS_URL: z.url({ protocol: /^rediss?$/ }),
});

export type Env = z.infer<typeof envSchema>;

/** Бросает исключение, если переменные окружения некорректны: приложение не стартует. */
export function validateEnv(raw: Record<string, unknown>): Env {
  const result = envSchema.safeParse(raw);
  if (!result.success) {
    throw new Error(`Некорректные переменные окружения:\n${z.prettifyError(result.error)}`);
  }
  return result.data;
}

/**
 * Подгружает .env (сначала apps/api/.env, затем общий в корне монорепозитория; пути от cwd)
 * и валидирует результат. Уже заданные переменные процесса не перезаписываются.
 */
export function loadEnv(): Env {
  for (const file of ['.env', '../../.env']) {
    try {
      process.loadEnvFile(resolve(process.cwd(), file));
    } catch {
      // файла может не быть: тогда значения берутся из окружения процесса
    }
  }
  return validateEnv(process.env);
}
