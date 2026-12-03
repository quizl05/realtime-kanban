import { onlineManager } from '@tanstack/react-query';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BoardChange, Card } from '../../api/types';
import { UNSYNCED_LOGOUT_WARNING } from '../auth/UserMenu';
import { opQueueKey } from '../../offline/offline-store';
import type { BoardEvent } from '../../realtime/events';
import { createFakeFetch, type FakeRequest, json, session, testUser } from '../../test/fake-api';
import { boardDetail, ids, noChanges } from '../../test/fake-boards';
import { createFakeRealtime } from '../../test/fake-realtime';
import { createTestOfflineStore, renderApp, type TestOfflineStore } from '../../test/render-app';
import type { OpQueue } from '../../offline/op-queue';
import { LOST_EDIT_ACCESS } from './ops';

const BOARD_PATH = `/boards/${ids.board}`;

let onLineSpy: ReturnType<typeof vi.spyOn> | null = null;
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

type Handler = (request: FakeRequest) => Response | Promise<Response> | undefined;

/**
 * Сервер: сессия, доска v5, пустая дельта. Карточки помнит: создание, перенос
 * и переименование отвечают их текущим состоянием, как настоящий API
 */
function server(extra: Handler = () => undefined) {
  const cards = new Map<string, Card>(
    boardDetail().columns.flatMap((c) => c.cards.map((card) => [card.id, card] as const)),
  );
  return createFakeFetch((request) => {
    const custom = extra(request);
    if (custom) return custom;
    const { method, path, body } = request;
    if (path === '/auth/refresh') return json(200, session('token'));
    if (path === '/auth/logout') return new Response(null, { status: 204 });
    if (method === 'GET' && path === BOARD_PATH) return json(200, boardDetail());
    if (method === 'GET' && path === '/boards') return json(200, []);
    if (method === 'GET' && path === `${BOARD_PATH}/changes`) return json(200, noChanges());
    if (method === 'DELETE') return new Response(null, { status: 204 });
    const input = (body ?? {}) as Partial<Card>;
    const cardId = path.match(/\/cards\/([^/]+)/)?.[1] ?? '';
    const save = (card: Card) => {
      cards.set(card.id, card);
      return card;
    };
    if (method === 'POST' && path.endsWith('/cards')) {
      const columnId = path.split('/')[4] ?? '';
      return json(
        201,
        save({ id: input.id ?? '', columnId, title: input.title ?? '', position: 'a5' }),
      );
    }
    const card = cards.get(cardId);
    if (!card)
      return json(404, { statusCode: 404, code: 'CARD_NOT_FOUND', message: 'Card not found' });
    if (method === 'POST' && path.endsWith('/move'))
      return json(
        200,
        save({ ...card, columnId: input.columnId ?? card.columnId, position: 'a0' }),
      );
    if (method === 'PATCH') return json(200, save({ ...card, title: input.title ?? card.title }));
    return json(404, { message: 'Not found' });
  });
}

/** Записи колонок и карточек, которые ушли на сервер, по порядку */
const writes = (requests: FakeRequest[]) =>
  requests.filter(
    (r) => r.method !== 'GET' && r.path.startsWith('/boards/') && r.path !== '/auth/refresh',
  );

async function openBoard(
  api: ReturnType<typeof server>,
  offline: TestOfflineStore = createTestOfflineStore(),
) {
  const realtime = createFakeRealtime();
  const app = renderApp(BOARD_PATH, api.fetch, realtime, undefined, offline);
  await screen.findByRole('article', { name: 'Авторизация' });
  return { ...app, realtime };
}

const column = (name: string) => screen.getByRole('region', { name });

function addCard(columnName: string, title: string) {
  const region = column(columnName);
  fireEvent.click(within(region).getByRole('button', { name: /Добавить карточку/ }));
  fireEvent.change(within(region).getByLabelText('Название новой карточки'), {
    target: { value: title },
  });
  fireEvent.click(within(region).getByRole('button', { name: 'Добавить' }));
}

function renameCard(from: string, to: string) {
  fireEvent.click(screen.getByRole('button', { name: `Изменить карточку «${from}»` }));
  fireEvent.change(screen.getByLabelText('Название карточки'), { target: { value: to } });
  fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }));
}

/**
 * Перенос в пустую колонку «В работе» — та же операция, что ставит BoardCanvas при отпускании
 * карточки (перетаскивание в jsdom без размеров элементов не воспроизвести)
 */
function moveToDoing(queue: OpQueue | null, title: string) {
  const card = screen.getByRole('article', { name: title });
  const cardId = card.getAttribute('data-card-id') ?? '';
  act(() =>
    queue?.enqueue({
      opId: crypto.randomUUID(),
      type: 'card:move',
      boardId: ids.board,
      params: { cardId, columnId: ids.doing, afterCardId: null, beforeCardId: null },
      createdAt: Date.now(),
      subject: title,
    }),
  );
}

describe('офлайн-очередь на доске', () => {
  it('карточка, созданная офлайн, переносится и переименовывается до отправки; уходит всё по порядку', async () => {
    const api = server();
    const { queue } = await openBoard(api);
    setBrowserOnline(false);

    addCard('Бэклог', 'Офлайн');
    const created = await screen.findByRole('article', { name: 'Офлайн' });
    expect(
      within(created).getByRole('img', { name: 'Не отправлено на сервер' }),
    ).toBeInTheDocument();
    moveToDoing(queue(), 'Офлайн');
    expect(within(column('В работе')).getByRole('article', { name: 'Офлайн' })).toBeInTheDocument();
    renameCard('Офлайн', 'Офлайн 2');
    expect(screen.getByRole('article', { name: 'Офлайн 2' })).toBeInTheDocument();
    expect(
      screen.getByText('Нет соединения (изменения сохраняются на устройстве) · в очереди: 3'),
    ).toBeInTheDocument();
    expect(writes(api.requests)).toEqual([]);

    setBrowserOnline(true);

    await waitFor(() => expect(writes(api.requests)).toHaveLength(3));
    const [create, move, rename] = writes(api.requests);
    const cardId = (create?.body as { id: string }).id;
    expect(create).toMatchObject({
      method: 'POST',
      path: `${BOARD_PATH}/columns/${ids.todo}/cards`,
      body: { id: cardId, title: 'Офлайн' },
    });
    expect(move).toMatchObject({
      method: 'POST',
      path: `${BOARD_PATH}/cards/${cardId}/move`,
      body: { columnId: ids.doing },
    });
    expect(rename).toMatchObject({
      method: 'PATCH',
      path: `${BOARD_PATH}/cards/${cardId}`,
      body: { title: 'Офлайн 2' },
    });
    const opIds = writes(api.requests).map((r) => r.headers.get('x-op-id'));
    expect(new Set(opIds).size).toBe(3);
    // Отправлено: значка больше нет, карточка на месте
    await waitFor(() =>
      expect(
        screen.queryByRole('img', { name: 'Не отправлено на сервер' }),
      ).not.toBeInTheDocument(),
    );
    expect(
      within(column('В работе')).getByRole('article', { name: 'Офлайн 2' }),
    ).toBeInTheDocument();
    // Очередь пуста: «Отправка…» больше не показывается
    expect(screen.queryByText('Отправка…')).not.toBeInTheDocument();
  });

  it('очередь переживает перезагрузку страницы: операции снова видны поверх доски и уходят при сети', async () => {
    const api = server();
    const offline = createTestOfflineStore();
    const first = await openBoard(api, offline);
    setBrowserOnline(false);
    addCard('Бэклог', 'До перезагрузки');
    fireEvent.click(screen.getByRole('button', { name: 'Удалить карточку «CRUD досок»' }));
    fireEvent.click(screen.getByRole('button', { name: 'Да, удалить' }));
    await waitFor(() =>
      expect(
        JSON.parse(offline.data.get(opQueueKey(testUser.id)) ?? '{"ops":[]}').ops,
      ).toHaveLength(2),
    );
    // Access-токена в очереди нет
    expect(offline.data.get(opQueueKey(testUser.id))).not.toContain('token');
    first.unmount();

    // «Перезагрузка»: то же хранилище, сети по-прежнему нет
    await openBoard(api, offline);
    expect(await screen.findByRole('article', { name: 'До перезагрузки' })).toBeInTheDocument();
    expect(screen.queryByRole('article', { name: 'CRUD досок' })).not.toBeInTheDocument();
    expect(writes(api.requests)).toEqual([]);

    setBrowserOnline(true);
    await waitFor(() =>
      expect(writes(api.requests).map((r) => r.method)).toEqual(['POST', 'DELETE']),
    );
    await waitFor(() => expect(offline.data.has(opQueueKey(testUser.id))).toBe(false));
  });

  it('отклонённое создание: карточка исчезает, уведомление с её названием висит, пока его не закроют', async () => {
    const api = server(({ method, path }) =>
      method === 'POST' && path.endsWith('/cards')
        ? json(409, { statusCode: 409, code: 'ID_CONFLICT', message: 'taken' })
        : undefined,
    );
    await openBoard(api);
    setBrowserOnline(false);
    addCard('Бэклог', 'Занятая');
    renameCard('Занятая', 'Занятая 2');
    setBrowserOnline(true);

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(
      'Карточку «Занятая» не удалось создать: такой идентификатор уже занят.',
    );
    expect(screen.queryByRole('article', { name: /Занятая/ })).not.toBeInTheDocument();
    // Зависимое переименование не отправлялось
    expect(writes(api.requests).map((r) => r.method)).toEqual(['POST']);

    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(screen.getByRole('alert')).toBeInTheDocument();
    fireEvent.click(within(screen.getByRole('alert')).getByRole('button', { name: 'Закрыть' }));
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
  });

  it('INSUFFICIENT_ROLE: все операции доски убраны, уведомление, доска перечитана', async () => {
    // Роль отбирают в момент отказа: «Только просмотр» видно только после перечитывания доски
    let role: 'owner' | 'viewer' = 'owner';
    const api = server(({ method, path }) => {
      if (method === 'GET' && path === BOARD_PATH) return json(200, boardDetail(role));
      if (method !== 'GET' && path.startsWith('/boards/')) {
        role = 'viewer';
        return json(403, { statusCode: 403, code: 'INSUFFICIENT_ROLE', message: 'no' });
      }
      return undefined;
    });
    await openBoard(api);
    setBrowserOnline(false);
    addCard('Бэклог', 'Не сохранится');
    renameCard('Авторизация', 'И это');
    setBrowserOnline(true);

    expect(await screen.findByRole('alert')).toHaveTextContent(LOST_EDIT_ACCESS);
    expect(writes(api.requests)).toHaveLength(1);
    expect(await screen.findByText('Только просмотр')).toBeInTheDocument();
    expect(screen.getByRole('article', { name: 'Авторизация' })).toBeInTheDocument();
    expect(screen.queryByRole('article', { name: 'Не сохранится' })).not.toBeInTheDocument();
  });
});

describe('выход из аккаунта и очередь', () => {
  it('с несинхронизированными изменениями спрашивает подтверждение; отмена ничего не теряет', async () => {
    const api = server();
    const offline = createTestOfflineStore();
    await openBoard(api, offline);
    setBrowserOnline(false);
    addCard('Бэклог', 'Не отправлена');

    fireEvent.click(screen.getByRole('button', { name: 'Выйти' }));
    const dialog = await screen.findByRole('dialog', { name: 'Выйти из аккаунта?' });
    expect(dialog).toHaveTextContent(UNSYNCED_LOGOUT_WARNING);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Отмена' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByRole('article', { name: 'Не отправлена' })).toBeInTheDocument();
    expect(api.count('POST', '/auth/logout')).toBe(0);

    fireEvent.click(screen.getByRole('button', { name: 'Выйти' }));
    fireEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', {
        name: 'Выйти и потерять изменения',
      }),
    );
    expect(await screen.findByRole('heading', { name: 'Вход' })).toBeInTheDocument();
    await waitFor(() => expect(offline.data.has(opQueueKey(testUser.id))).toBe(false));
  });

  it('без неотправленных операций выходит сразу, без вопроса', async () => {
    const api = server();
    await openBoard(api);

    fireEvent.click(screen.getByRole('button', { name: 'Выйти' }));

    expect(await screen.findByRole('heading', { name: 'Вход' })).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});

describe('догон по дельте', () => {
  const meta = (version: number) => ({
    boardId: ids.board,
    version,
    actorId: 'user-2',
    originClientId: 'other-tab',
  });
  const asChange = (event: BoardEvent): BoardChange => ({
    version: event.payload.version,
    type: event.type,
    entityId: '',
    actorId: 'user-2',
    createdAt: new Date(0).toISOString(),
    payload: event.payload as unknown as Record<string, unknown>,
  });
  const rename = (version: number, title: string): BoardEvent => ({
    type: 'card:updated',
    payload: {
      ...meta(version),
      card: { id: ids.auth, columnId: ids.todo, title, position: 'a0' },
    },
  });

  /** Доска открыта, сокет подключён; разрыв версий запускает догон */
  async function gap(handler: Handler) {
    const api = server(handler);
    const { realtime } = await openBoard(api);
    await realtime.connect();
    await realtime.emit('card:updated', rename(9, 'Из сокета').payload as never);
    return api;
  }

  it('после очереди: свои изменения из дельты тоже применяются по порядку версий — итог как на сервере', async () => {
    // Пока мы были офлайн, другой переименовал ту же карточку (v6); наше переименование
    // сервер применил позже (v7). Ответ REST уже в снимке, но дельта приносит v6 после него
    const api = server(({ method, path, query }) => {
      if (method !== 'GET' || path !== `${BOARD_PATH}/changes`) return undefined;
      const own = rename(7, 'Моё');
      own.payload.originClientId = 'this-tab';
      own.payload.actorId = testUser.id;
      const changes = [rename(6, 'Чужое'), own].filter(
        (e) => e.payload.version > Number(query.get('since')),
      );
      return json(200, { currentVersion: 7, changes: changes.map(asChange), hasMore: false });
    });
    const { queryClient } = await openBoard(api);
    setBrowserOnline(false);
    renameCard('Авторизация', 'Моё');
    setBrowserOnline(true);

    await waitFor(() =>
      expect(
        queryClient.getQueryData<{ version: number }>(['boards', 'detail', ids.board])?.version,
      ).toBe(7),
    );
    expect(screen.getByRole('article', { name: 'Моё' })).toBeInTheDocument();
    expect(screen.queryByRole('article', { name: 'Чужое' })).not.toBeInTheDocument();
  });

  it('hasMore: запрашивает страницы, пока они есть, с версии последнего изменения', async () => {
    const api = await gap(({ method, path, query }) => {
      if (method !== 'GET' || path !== `${BOARD_PATH}/changes`) return undefined;
      const since = Number(query.get('since'));
      return since === 5
        ? json(200, {
            currentVersion: 9,
            changes: [6, 7].map((v) => asChange(rename(v, `v${v}`))),
            hasMore: true,
          })
        : json(200, {
            currentVersion: 9,
            changes: [8, 9].map((v) => asChange(rename(v, `v${v}`))),
            hasMore: false,
          });
    });

    expect(await screen.findByRole('article', { name: 'v9' })).toBeInTheDocument();
    expect(screen.getByText('Синхронизировано · v.9')).toBeInTheDocument();
    expect(
      api.requests.filter((r) => r.path.endsWith('/changes')).map((r) => r.query.get('since')),
    ).toEqual(['5', '7']);
    expect(api.count('GET', BOARD_PATH)).toBe(1);
  });

  it('410 RESYNC_REQUIRED: доска перечитывается целиком', async () => {
    const api = await gap(({ method, path }) =>
      method === 'GET' && path === `${BOARD_PATH}/changes`
        ? json(410, { statusCode: 410, code: 'RESYNC_REQUIRED', message: 'reload' })
        : undefined,
    );
    await waitFor(() => expect(api.count('GET', BOARD_PATH)).toBe(2));
  });

  it('версии в дельте не сходятся с currentVersion: доска перечитывается целиком', async () => {
    const api = await gap(({ method, path }) =>
      method === 'GET' && path === `${BOARD_PATH}/changes`
        ? json(200, {
            currentVersion: 9,
            changes: [asChange(rename(6, 'v6'))],
            hasMore: false,
          })
        : undefined,
    );
    await waitFor(() => expect(api.count('GET', BOARD_PATH)).toBe(2));
  });

  it('пропуск версии внутри дельты: доска перечитывается целиком', async () => {
    const api = await gap(({ method, path }) =>
      method === 'GET' && path === `${BOARD_PATH}/changes`
        ? json(200, {
            currentVersion: 9,
            changes: [asChange(rename(6, 'v6')), asChange(rename(8, 'v8'))],
            hasMore: false,
          })
        : undefined,
    );
    await waitFor(() => expect(api.count('GET', BOARD_PATH)).toBe(2));
    // Версию 8 после пропуска 7 не применяем
    expect(screen.queryByRole('article', { name: 'v8' })).not.toBeInTheDocument();
  });
});
