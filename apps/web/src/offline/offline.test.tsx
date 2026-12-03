import { onlineManager } from '@tanstack/react-query';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApiClient } from '../api/client';
import type { BoardDetail, BoardSummary, PublicUser } from '../api/types';
import { createQueryClient } from '../app/query-client';
import { tryRefresh } from '../auth/AuthProvider';
import { boardKeys } from '../features/board/queries';
import { API_URL, createFakeFetch, json, session, testUser } from '../test/fake-api';
import { boardDetail, boardSummaries, ids } from '../test/fake-boards';
import { createFakeRealtime } from '../test/fake-realtime';
import { createTestOfflineStore, renderApp, type TestOfflineStore } from '../test/render-app';
import { deriveConnectivity, OFFLINE_WRITE_HINT } from './connectivity';
import { queryCacheKey, ydocName } from './offline-store';

const BOARD_PATH = `/boards/${ids.board}`;
const otherUser: PublicUser = { id: 'user-9', email: 'boris@example.com', name: 'Борис' };

/** Нет сети: fetch падает, как в браузере без подключения */
const networkDown = () => {
  throw new TypeError('Failed to fetch');
};

let onLineSpy: ReturnType<typeof vi.spyOn> | null = null;

/** navigator.onLine и события online/offline */
function setBrowserOnline(online: boolean) {
  onLineSpy ??= vi.spyOn(navigator, 'onLine', 'get');
  onLineSpy.mockReturnValue(online);
  act(() => {
    window.dispatchEvent(new Event(online ? 'online' : 'offline'));
  });
}

afterEach(() => {
  onLineSpy?.mockRestore();
  onLineSpy = null;
  onlineManager.setOnline(true);
});

/** Кладёт в офлайн-хранилище кэш досок пользователя, как это сделало бы приложение */
async function seedCache(
  offline: TestOfflineStore,
  userId: string,
  data: { boards?: BoardSummary[]; board?: BoardDetail },
) {
  const queryClient = createQueryClient();
  const { stop, restored } = offline.store.startPersisting(queryClient, userId);
  await restored;
  if (data.boards) queryClient.setQueryData(boardKeys.list(), data.boards);
  if (data.board) queryClient.setQueryData(boardKeys.detail(data.board.id), data.board);
  const marker = data.board?.title ?? data.boards?.[0]?.title ?? '';
  await waitFor(() => expect(offline.data.get(queryCacheKey(userId))).toContain(marker));
  stop();
}

describe('итоговый статус соединения из трёх источников', () => {
  const base = { online: true, offlineOnly: false, socket: 'connected', card: null } as const;

  it.each([
    [{}, 'synced', true],
    [{ online: false }, 'offline', false],
    [{ offlineOnly: true }, 'offline', false],
    // Браузер «онлайн», но сокет потерян: API, скорее всего, недоступен
    [{ socket: 'reconnecting' }, 'reconnecting', false],
    [{ socket: 'connecting' }, 'connecting', true],
    // Сокет в порядке, переподключается только документ карточки
    [{ card: 'reconnecting' }, 'reconnecting', true],
    [{ card: 'connected' }, 'synced', true],
    // Нет сети важнее всего остального
    [{ online: false, socket: 'reconnecting', card: 'reconnecting' }, 'offline', false],
  ] as const)('%o → %s, запись %s', (input, status, canWrite) => {
    expect(deriveConnectivity({ ...base, ...input })).toEqual({ status, canWrite });
  });
});

describe('«нет сети» против 401 при /auth/refresh', () => {
  const clientWith = (handler: Parameters<typeof createFakeFetch>[0]) =>
    createApiClient({ baseUrl: API_URL, fetch: createFakeFetch(handler).fetch, clientId: 't' });

  it('классифицирует ответ сервера явно', async () => {
    expect(await tryRefresh(clientWith(() => json(200, session('a'))))).toMatchObject({
      kind: 'session',
    });
    expect(await tryRefresh(clientWith(() => json(401, {})))).toEqual({ kind: 'unauthorized' });
    expect(await tryRefresh(clientWith(networkDown))).toEqual({ kind: 'unreachable' });
    expect(await tryRefresh(clientWith(() => json(503, {})))).toEqual({ kind: 'unreachable' });
  });

  it('без сети пускает по сохранённому пользователю и показывает кэшированные доски', async () => {
    const offline = createTestOfflineStore();
    await offline.store.saveLastUser(testUser);
    await seedCache(offline, testUser.id, { boards: boardSummaries, board: boardDetail() });
    const api = createFakeFetch(networkDown);

    const { router } = renderApp('/boards', api.fetch, undefined, undefined, offline);

    const list = await screen.findByRole('list', { name: 'Ваши доски' });
    expect(within(list).getByText('Портфолио')).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/boards');
    expect(screen.getByText(testUser.name)).toBeInTheDocument();
    // Создание доски пишет через REST напрямую: офлайн недоступно
    const create = screen.getByRole('button', { name: 'Создать доску' });
    expect(create).toHaveAttribute('aria-disabled', 'true');
    expect(create).toHaveAttribute('title', OFFLINE_WRITE_HINT);

    // Доска тоже из кэша, интерфейс в режиме «нет соединения»
    fireEvent.click(within(list).getByRole('link', { name: /Портфолио/ }));
    expect(await screen.findByRole('article', { name: 'Авторизация' })).toBeInTheDocument();
    expect(
      screen.getByText('Нет соединения (изменения сохраняются на устройстве)'),
    ).toBeInTheDocument();
    // Колонки и карточки идут через офлайн-очередь: доступны и без сети
    expect(screen.getByRole('button', { name: 'Добавить колонку' })).not.toHaveAttribute(
      'aria-disabled',
    );
  });

  it('без сети и без сохранённого пользователя — экран входа', async () => {
    const api = createFakeFetch(networkDown);
    const { router } = renderApp('/boards', api.fetch);

    expect(await screen.findByRole('heading', { name: 'Вход' })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/login');
  });

  it('401 при старте: выход как раньше, офлайн-кэш этого пользователя удаляется', async () => {
    const offline = createTestOfflineStore();
    await offline.store.saveLastUser(testUser);
    await seedCache(offline, testUser.id, { boards: boardSummaries });
    await offline.store.registerDoc(testUser.id, ids.auth, ids.board);
    const api = createFakeFetch(() => json(401, { message: 'Unauthorized' }));

    renderApp('/boards', api.fetch, undefined, undefined, offline);

    expect(await screen.findByRole('heading', { name: 'Вход' })).toBeInTheDocument();
    await waitFor(() => expect(offline.data.size).toBe(0));
    expect(offline.deletedDatabases).toEqual([ydocName(testUser.id, ids.auth)]);
  });

  it('режим «только офлайн» подтверждает сессию, когда сеть вернулась', async () => {
    const offline = createTestOfflineStore();
    await offline.store.saveLastUser(testUser);
    await seedCache(offline, testUser.id, { boards: boardSummaries });
    let networkUp = false;
    const api = createFakeFetch(({ method, path }) => {
      if (!networkUp) return networkDown();
      if (path === '/auth/refresh') return json(200, session('fresh'));
      if (method === 'GET' && path === '/boards') return json(200, boardSummaries);
      return json(404, {});
    });
    const { client } = renderApp('/boards', api.fetch, undefined, undefined, offline);
    await screen.findByRole('list', { name: 'Ваши доски' });
    expect(client.getAccessToken()).toBeNull();

    networkUp = true;
    setBrowserOnline(true);
    await waitFor(() => expect(client.getAccessToken()).toBe('fresh'));
  });
});

describe('офлайн-кэш и выход', () => {
  it('выход очищает весь офлайн-кэш пользователя, включая Yjs-документы', async () => {
    const offline = createTestOfflineStore();
    await offline.store.registerDoc(testUser.id, ids.auth, ids.board);
    const api = createFakeFetch(({ method, path }) => {
      if (path === '/auth/refresh') return json(200, session('token'));
      if (path === '/auth/logout') return new Response(null, { status: 204 });
      if (method === 'GET' && path === '/boards') return json(200, boardSummaries);
      return json(404, {});
    });
    renderApp('/boards', api.fetch, undefined, undefined, offline);
    await screen.findByRole('list', { name: 'Ваши доски' });
    await waitFor(() =>
      expect(offline.data.get(queryCacheKey(testUser.id))).toContain('Портфолио'),
    );
    expect(offline.data.has('session:last-user')).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: 'Выйти' }));

    await screen.findByRole('heading', { name: 'Вход' });
    await waitFor(() => expect(offline.data.size).toBe(0));
    expect(offline.deletedDatabases).toEqual([ydocName(testUser.id, ids.auth)]);
    // Запоздалое сохранение кэша не возвращает его на диск
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(offline.data.size).toBe(0);
  });

  it('кэш одного пользователя не виден другому', async () => {
    const offline = createTestOfflineStore();
    await seedCache(offline, otherUser.id, {
      boards: [{ id: ids.board, title: 'Секрет Бориса', role: 'owner' }],
    });
    const api = createFakeFetch(({ method, path }) => {
      if (path === '/auth/refresh') return json(200, session('token'));
      if (method === 'GET' && path === '/boards') return json(200, []);
      return json(404, {});
    });

    renderApp('/boards', api.fetch, undefined, undefined, offline);

    expect(await screen.findByText('Пока нет ни одной доски')).toBeInTheDocument();
    expect(screen.queryByText('Секрет Бориса')).not.toBeInTheDocument();
    // У каждого свой ключ; кэш Бориса не тронут
    await waitFor(() => expect(offline.data.has(queryCacheKey(testUser.id))).toBe(true));
    expect(offline.data.get(queryCacheKey(otherUser.id))).toContain('Секрет Бориса');
    expect(offline.data.get(queryCacheKey(testUser.id))).not.toContain('Секрет Бориса');
  });

  it('в IndexedDB не попадает access-токен', async () => {
    const offline = createTestOfflineStore();
    const api = createFakeFetch(({ method, path }) => {
      if (path === '/auth/refresh') return json(200, session('secret-access-token'));
      if (method === 'GET' && path === '/boards') return json(200, boardSummaries);
      return json(404, {});
    });
    renderApp('/boards', api.fetch, undefined, undefined, offline);
    await screen.findByRole('list', { name: 'Ваши доски' });
    await waitFor(() => expect(offline.data.size).toBeGreaterThanOrEqual(2));

    for (const value of offline.data.values()) expect(value).not.toContain('secret-access-token');
  });
});

describe('запись без соединения', () => {
  async function openBoardOnline() {
    const api = createFakeFetch(({ method, path }) => {
      if (path === '/auth/refresh') return json(200, session('token'));
      if (method === 'GET' && path === BOARD_PATH) return json(200, boardDetail('owner'));
      if (method === 'GET' && path === `${BOARD_PATH}/members`)
        return json(200, [{ ...testUser, role: 'owner' }]);
      return json(201, {});
    });
    const realtime = createFakeRealtime();
    const app = renderApp(BOARD_PATH, api.fetch, realtime);
    await screen.findByRole('article', { name: 'Авторизация' });
    return { api, ...app };
  }

  const queueButtons = () => [
    screen.getByRole('button', { name: 'Добавить колонку' }),
    screen.getByRole('button', { name: 'Добавить карточку в колонку «Бэклог»' }),
    screen.getByRole('button', { name: 'Переименовать колонку «Бэклог»' }),
    screen.getByRole('button', { name: 'Изменить карточку «Авторизация»' }),
    screen.getByRole('button', { name: 'Удалить карточку «Авторизация»' }),
  ];

  async function openMembers() {
    fireEvent.click(screen.getByRole('button', { name: 'Участники' }));
    const dialog = await screen.findByRole('dialog', { name: /Участники/ });
    fireEvent.change(within(dialog).getByLabelText('Email пользователя'), {
      target: { value: 'boris@example.com' },
    });
    return dialog;
  }

  it('без сети доски и участники недоступны с подсказкой, а колонки и карточки работают через очередь', async () => {
    const { api } = await openBoardOnline();
    setBrowserOnline(false);

    expect(
      screen.getByText('Нет соединения (изменения сохраняются на устройстве)'),
    ).toBeInTheDocument();
    for (const button of queueButtons()) expect(button).not.toHaveAttribute('aria-disabled');

    // Участники пишут через REST напрямую: без сети нельзя
    const dialog = await openMembers();
    const add = within(dialog).getByRole('button', { name: 'Добавить' });
    expect(add).toHaveAttribute('aria-disabled', 'true');
    expect(add).toHaveAttribute('title', OFFLINE_WRITE_HINT);
    fireEvent.submit(within(dialog).getByRole('form', { name: 'Добавить участника' }));
    fireEvent.keyDown(dialog, { key: 'Escape' });

    // Карточка, удалённая офлайн, сразу пропадает и ждёт отправки в очереди
    fireEvent.click(screen.getByRole('button', { name: 'Удалить карточку «Авторизация»' }));
    fireEvent.click(screen.getByRole('button', { name: 'Да, удалить' }));
    expect(screen.queryByRole('article', { name: 'Авторизация' })).not.toBeInTheDocument();
    expect(
      screen.getByText('Нет соединения (изменения сохраняются на устройстве) · в очереди: 1'),
    ).toBeInTheDocument();
    expect(api.requests.filter((r) => r.method !== 'GET' && r.path !== '/auth/refresh')).toEqual(
      [],
    );

    setBrowserOnline(true);
    await waitFor(() => expect(api.requests.filter((r) => r.method === 'DELETE')).toHaveLength(1));
    expect(
      within(await openMembers()).getByRole('button', { name: 'Добавить' }),
    ).not.toHaveAttribute('aria-disabled');
  });

  it('браузер «онлайн», но сокет потерян: участники недоступны, статус «Переподключение…»', async () => {
    const { realtime } = await openBoardOnline();
    await realtime.connect();
    expect(screen.getByText('Синхронизировано · v.5')).toBeInTheDocument();

    await realtime.disconnect();

    expect(screen.getByText('Переподключение…')).toBeInTheDocument();
    for (const button of queueButtons()) expect(button).not.toHaveAttribute('aria-disabled');
    const dialog = await openMembers();
    expect(within(dialog).getByRole('button', { name: 'Добавить' })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
  });
});
