import type { VitePWAOptions } from 'vite-plugin-pwa';

/** Цвет #rrggbb из токена темы (@theme в src/styles/index.css) */
export function themeColor(css: string, token: string): string {
  const match = css.match(new RegExp(`--${token}:\\s*(#[0-9a-fA-F]{6})\\b`));
  if (!match?.[1]) throw new Error(`Токен --${token} не найден или не в формате #rrggbb`);
  return match[1];
}

/**
 * Пути, которые service worker не трогает: API (Socket.io и Hocuspocus на том же сервере,
 * если фронт и API когда-нибудь окажутся на одном origin). Данные идут только через IndexedDB
 * и очередь операций, а не через кэш service worker'а.
 */
export const NAVIGATION_DENYLIST = [/^\/socket\.io\//, /^\/collab(\/|$)/, /^\/api\//];

/**
 * Настройки vite-plugin-pwa: оболочка приложения в предкэше (Workbox, generateSW),
 * обновление только по согласию пользователя (registerType: 'prompt').
 */
export function createPwaOptions(css: string): Partial<VitePWAOptions> {
  const background = themeColor(css, 'color-bg');
  return {
    strategies: 'generateSW',
    registerType: 'prompt',
    // Регистрирует приложение само (src/pwa/pwa-update.ts), только в production-сборке
    injectRegister: false,
    // В pnpm dev service worker не нужен: он мешал бы разработке
    devOptions: { enabled: false },
    manifest: {
      name: 'Realtime Kanban',
      short_name: 'Kanban',
      description: 'Совместная канбан-доска, которая работает и без интернета',
      lang: 'ru',
      dir: 'ltr',
      start_url: '/',
      scope: '/',
      display: 'standalone',
      theme_color: background,
      background_color: background,
      icons: [
        { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
        { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
        {
          src: '/icons/icon-maskable-192.png',
          sizes: '192x192',
          type: 'image/png',
          purpose: 'maskable',
        },
        {
          src: '/icons/icon-maskable-512.png',
          sizes: '512x512',
          type: 'image/png',
          purpose: 'maskable',
        },
      ],
    },
    workbox: {
      // Вся оболочка: index.html, все JS-чанки (в том числе ленивая панель карточки
      // с TipTap и Yjs), CSS и шрифты. Манифест и его иконки плагин добавляет сам
      globPatterns: ['**/*.{html,js,css,woff2,svg}'],
      // Чанк панели карточки больше 500 КБ: поднимаем лимит, чтобы он не выпал из предкэша
      maximumFileSizeToCacheInBytes: 3 * 1024 * 1024,
      // Прямая загрузка /boards, /boards/:id, /login без сети открывает приложение
      navigateFallback: '/index.html',
      navigateFallbackDenylist: NAVIGATION_DENYLIST,
      // Никакого кэша запросов во время работы: только предкэш оболочки
      runtimeCaching: [],
      cleanupOutdatedCaches: true,
      // Новая версия ждёт согласия пользователя (в IndexedDB может лежать неотправленная очередь)
      skipWaiting: false,
      clientsClaim: false,
    },
  };
}
