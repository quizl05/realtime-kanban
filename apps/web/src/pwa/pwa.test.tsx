import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeFetch, json, session } from '../test/fake-api';
import { pwaRegister } from '../test/pwa-register-stub';
import { renderApp } from '../test/render-app';
import { createPwaOptions, NAVIGATION_DENYLIST, themeColor } from './pwa-options';
import { createPwaUpdater, type PwaUpdater } from './pwa-update';
import { UPDATE_AVAILABLE, UpdateNotice } from './UpdateNotice';

// Тесты запускаются из apps/web
const themeCss = readFileSync(resolve(process.cwd(), 'src/styles/index.css'), 'utf8');

beforeEach(() => pwaRegister.reset());

describe('регистрация service worker', () => {
  it('регистрирует сразу и ждёт согласия на обновление (registerType: prompt)', () => {
    const updater = createPwaUpdater();

    expect(pwaRegister.registrations).toHaveLength(1);
    expect(pwaRegister.registrations[0]).toMatchObject({ immediate: true });
    expect(pwaRegister.registrations[0]?.onNeedRefresh).toBeTypeOf('function');
    // Новая версия сама не включается
    expect(updater.getSnapshot()).toEqual({ needRefresh: false });
    expect(pwaRegister.updates).toEqual([]);

    act(() => pwaRegister.announceUpdate());
    expect(updater.getSnapshot()).toEqual({ needRefresh: true });
    expect(pwaRegister.updates).toEqual([]);
  });
});

describe('уведомление «Доступна новая версия»', () => {
  let updater: PwaUpdater;

  function renderNotice(unsynced = 0) {
    updater = createPwaUpdater();
    const view = render(<UpdateNotice updater={updater} unsynced={unsynced} />);
    return view;
  }
  const notice = () => screen.getByRole('region', { name: UPDATE_AVAILABLE });

  it('не показывается, пока новой версии нет; потом — с кнопкой «Обновить»', () => {
    renderNotice();
    expect(screen.queryByText(UPDATE_AVAILABLE)).not.toBeInTheDocument();

    act(() => pwaRegister.announceUpdate());

    expect(within(notice()).getByRole('status')).toHaveTextContent(UPDATE_AVAILABLE);
    expect(within(notice()).getByRole('button', { name: 'Обновить' })).toBeInTheDocument();
  });

  it('очередь пуста: «Обновить» сразу включает новую версию', () => {
    renderNotice(0);
    act(() => pwaRegister.announceUpdate());

    fireEvent.click(screen.getByRole('button', { name: 'Обновить' }));

    expect(pwaRegister.updates).toEqual([true]);
  });

  it('есть неотправленные операции: сначала предупреждение, обновление только после подтверждения', () => {
    renderNotice(3);
    act(() => pwaRegister.announceUpdate());

    fireEvent.click(screen.getByRole('button', { name: 'Обновить' }));

    expect(pwaRegister.updates).toEqual([]);
    expect(notice()).toHaveTextContent('Есть несинхронизированные изменения: 3');
    // Фокус на главной кнопке предупреждения: дальше можно с клавиатуры
    const confirm = screen.getByRole('button', { name: 'Обновить всё равно' });
    expect(confirm).toHaveFocus();

    // Escape и «Подождать» возвращают назад без обновления
    fireEvent.keyDown(confirm, { key: 'Escape' });
    expect(screen.getByRole('button', { name: 'Обновить' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Обновить' }));
    fireEvent.click(screen.getByRole('button', { name: 'Подождать' }));
    expect(pwaRegister.updates).toEqual([]);

    fireEvent.click(screen.getByRole('button', { name: 'Обновить' }));
    fireEvent.click(screen.getByRole('button', { name: 'Обновить всё равно' }));
    expect(pwaRegister.updates).toEqual([true]);
  });

  it('«Позже» прячет уведомление до следующей версии', () => {
    renderNotice();
    act(() => pwaRegister.announceUpdate());

    fireEvent.click(screen.getByRole('button', { name: 'Позже' }));
    expect(screen.queryByText(UPDATE_AVAILABLE)).not.toBeInTheDocument();
    expect(pwaRegister.updates).toEqual([]);

    act(() => pwaRegister.announceUpdate());
    expect(screen.getByText(UPDATE_AVAILABLE)).toBeInTheDocument();
  });
});

describe('настройки предкэша', () => {
  const options = createPwaOptions(themeCss);

  it('оболочка целиком в предкэше: HTML, все JS-чанки (с ленивой панелью карточки), CSS, шрифты', () => {
    const [patterns] = options.workbox?.globPatterns ?? [];
    expect(patterns).toBeDefined();
    for (const ext of ['html', 'js', 'css', 'woff2']) expect(patterns).toContain(ext);
    // Чанк панели карточки (~570 КБ) не должен выпасть по лимиту размера
    expect(options.workbox?.maximumFileSizeToCacheInBytes).toBeGreaterThan(1024 * 1024);
  });

  it('SPA-маршруты открываются без сети, а API, /socket.io и /collab не перехватываются и не кэшируются', () => {
    expect(options.workbox?.navigateFallback).toBe('/index.html');
    expect(options.workbox?.runtimeCaching).toEqual([]);
    const denied = (path: string) => NAVIGATION_DENYLIST.some((pattern) => pattern.test(path));
    for (const path of ['/socket.io/?EIO=4', '/collab', '/collab/x', '/api/boards']) {
      expect(denied(path)).toBe(true);
    }
    for (const path of ['/boards', `/boards/42`, '/login', '/']) expect(denied(path)).toBe(false);
  });

  it('обновление только по согласию; в dev service worker выключен', () => {
    expect(options.registerType).toBe('prompt');
    expect(options.strategies).toBe('generateSW');
    expect(options.devOptions?.enabled).toBe(false);
    expect(options.workbox?.skipWaiting).toBe(false);
  });

  it('манифест: русский, standalone, цвета из темы, иконки 192 и 512 и maskable', () => {
    const manifest = options.manifest || {};
    expect(manifest).toMatchObject({
      name: 'Realtime Kanban',
      short_name: 'Kanban',
      lang: 'ru',
      display: 'standalone',
      theme_color: themeColor(themeCss, 'color-bg'),
      background_color: themeColor(themeCss, 'color-bg'),
    });
    const icons = manifest.icons ?? [];
    expect(icons.map((icon) => `${icon.sizes} ${icon.purpose}`)).toEqual([
      '192x192 any',
      '512x512 any',
      '192x192 maskable',
      '512x512 maskable',
    ]);
  });

  it('цвет берётся из токена темы; неизвестный токен — ошибка, а не тихий дефолт', () => {
    expect(themeColor('--color-bg: #0b0d0d;', 'color-bg')).toBe('#0b0d0d');
    expect(() => themeColor(themeCss, 'color-nope')).toThrow(/color-nope/);
  });
});

describe('выход из аккаунта и кэш service worker', () => {
  const realCaches = globalThis.caches;
  afterEach(() => {
    Object.defineProperty(globalThis, 'caches', { value: realCaches, configurable: true });
  });

  it('выход не трогает предкэш оболочки: в нём нет данных пользователя', async () => {
    const cacheStorage = { delete: vi.fn(), keys: vi.fn(async () => []), open: vi.fn() };
    Object.defineProperty(globalThis, 'caches', { value: cacheStorage, configurable: true });
    const api = createFakeFetch(({ path }) => {
      if (path === '/auth/refresh') return json(200, session('token'));
      if (path === '/auth/logout') return new Response(null, { status: 204 });
      return json(200, []);
    });
    renderApp('/boards', api.fetch);
    await screen.findByRole('heading', { name: 'Доски' });

    fireEvent.click(screen.getByRole('button', { name: 'Выйти' }));
    await screen.findByRole('heading', { name: 'Вход' });

    expect(cacheStorage.delete).not.toHaveBeenCalled();
    expect(cacheStorage.open).not.toHaveBeenCalled();
  });
});
