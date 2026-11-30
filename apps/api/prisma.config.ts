import { defineConfig, env } from 'prisma/config';

// Единый .env лежит в корне монорепозитория (его же читает docker compose).
// Если файла нет, переменные берутся из окружения процесса (CI, деплой).
try {
  process.loadEnvFile(new URL('../../.env', import.meta.url));
} catch {
  // .env не обязателен
}

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: {
    path: 'prisma/migrations',
  },
  datasource: {
    url: env('DATABASE_URL'),
  },
});
