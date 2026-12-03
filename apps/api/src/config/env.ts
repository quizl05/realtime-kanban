import { resolve } from 'node:path';
import { z } from 'zod';

export const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  // 127.0.0.1 — только локально; в контейнере / на хостинге задаём 0.0.0.0
  HOST: z.string().trim().min(1).default('127.0.0.1'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  // true — доверять X-Forwarded-For от прокси (request.ip = реальный IP клиента)
  TRUST_PROXY: z.stringbool().default(false),
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
  REDIS_URL: z.url({ protocol: /^rediss?$/ }),
  // Origin'ы фронтенда для CORS (запросы с cookie): схема, хост и порт, без пути.
  // Несколько — через запятую (dev-сервер 5173 и vite preview 4173); одно значение тоже годится
  WEB_ORIGIN: z
    .string()
    .default('http://localhost:5173')
    .transform((value) =>
      value
        .split(',')
        .map((origin) => origin.trim())
        .filter(Boolean),
    )
    .pipe(
      z.array(z.url({ protocol: /^https?$/ }).transform((value) => new URL(value).origin)).min(1),
    )
    .transform((origins) => [...new Set(origins)]),
  // Секрет подписи access-токенов (HS256): не короче 32 символов
  JWT_SECRET: z.string().min(32),
  REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().min(1).max(365).default(30),
  // Сколько попыток login / register разрешено с одного IP за минуту
  AUTH_RATE_LIMIT_MAX: z.coerce.number().int().min(1).default(10),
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
