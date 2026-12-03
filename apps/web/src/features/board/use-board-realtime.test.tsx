import { QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, renderHook, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import { createApiClient } from '../../api/client';
import type { BoardChange, BoardDetail, BoardRole, Card } from '../../api/types';
import { createQueryClient } from '../../app/query-client';
import { AuthProvider } from '../../auth/AuthProvider';
import type { BoardEvent, ChangeMeta } from '../../realtime/events';
import { RealtimeProvider } from '../../realtime/RealtimeProvider';
import { API_URL, createFakeFetch, deferred, json, session, testUser } from '../../test/fake-api';
import { boardDetail, boardSummaries, ids } from '../../test/fake-boards';
import { createFakeRealtime } from '../../test/fake-realtime';
import { renderApp } from '../../test/render-app';
import { boardKeys, useBoard } from './queries';
import { useBoardRealtime } from './use-board-realtime';

const BOARD_PATH = `/boards/${ids.board}`;
const MARAT = { id: 'user-2', name: 'Марат Галиев' };
const NEW_COLUMN = '88888888-8888-4888-8888-888888888888';
const NEW_CARD = '99999999-9999-4999-8999-999999999999';

/** Поля события от другого пользователя (или от этой вкладки, если origin = 'this-tab') */
const meta = (version: number, origin = 'other-tab', actorId = MARAT.id): ChangeMeta => ({
  boardId: ids.board,
  version,
  actorId,
  originClientId: origin,
});

const card = (id: string, columnId: string, title: string, position: string): Card => ({
  id,
  columnId,
  title,
  position,
});

/** Строка журнала (дельта) из события */
const change = (event: BoardEvent): BoardChange => ({
  version: event.payload.version,
  type: event.type,
  entityId: '',
  actorId: event.payload.actorId,
  createdAt: new Date(0).toISOString(),
  payload: event.payload as unknown as Record<string, unknown>,
});

/** Ответ GET /changes по журналу событий */
function deltaResponse(journal: BoardEvent[], since: number) {
  return json(200, {
    currentVersion: journal.at(-1)?.payload.version ?? 5,
    changes: journal.filter((e) => e.payload.version > since).map(change),
    hasMore: false,
  });
}

/** Доска версии 5 открыта, сокет подключён и зашёл в комнату */
async function openBoard(role: BoardRole = 'owner', journal: BoardEvent[] = []) {
  let removed = false;
  const api = createFakeFetch(({ method, path, query }) => {
    if (path === '/auth/refresh') return json(200, session('token'));
    if (method === 'GET' && path === BOARD_PATH) return json(200, boardDetail(role));
    if (method === 'GET' && path === `${BOARD_PATH}/changes`)
      return deltaResponse(journal, Number(query.get('since')));
    if (method === 'GET' && path === '/boards')
      return json(200, removed ? boardSummaries.slice(1) : boardSummaries);
    if (method === 'GET' && path === `${BOARD_PATH}/members`) return json(200, []);
    return json(404, { message: 'Not found' });
  });
  const realtime = createFakeRealtime();
  realtime.setAck(() => ({
    ok: true,
    version: 5,
    presence: [{ id: testUser.id, name: testUser.name }, MARAT],
  }));
  const app = renderApp(BOARD_PATH, api.fetch, realtime);
  await screen.findByRole('article', { name: 'Авторизация' });
  await realtime.connect();
  const markRemoved = () => {
    removed = true;
  };
  return { api, markRemoved, ...app };
}

const column = (name: string) => screen.getByRole('region', { name });
const titles = (region: HTMLElement) =>
  within(region)
    .queryAllByRole('article')
    .map((a) => a.getAttribute('aria-label'));

describe('realtime на странице доски', () => {
  it('заходит в комнату, показывает присутствие и статус, выходит при уходе со страницы', async () => {
    const { realtime } = await openBoard();

    expect(realtime.joins).toEqual([ids.board]);
    const presence = screen.getByRole('list', { name: 'Сейчас на доске' });
    await waitFor(() => expect(within(presence).getAllByRole('listitem')).toHaveLength(2));
    expect(within(presence).getByTitle('Аня (вы) — на доске')).toHaveTextContent('ВЫ');
    expect(within(presence).getByTitle('Марат Галиев — на доске')).toHaveTextContent('МГ');
    expect(screen.getByText('Синхронизировано · v.5')).toBeInTheDocument();

    await realtime.emit('presence:update', {
      boardId: ids.board,
      users: [{ id: testUser.id, name: testUser.name }],
    });
    expect(within(presence).getAllByRole('listitem')).toHaveLength(1);

    await realtime.disconnect();
    expect(screen.getByText('Переподключение…')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('link', { name: 'Мои доски' }));
    await screen.findByRole('heading', { name: 'Доски' });
    expect(realtime.leaves).toEqual([ids.board]);
  });

  it('применяет каждый тип события к кэшу без перезагрузки доски', async () => {
    const { api, realtime } = await openBoard();

    await realtime.emit('column:created', {
      ...meta(6),
      column: { id: NEW_COLUMN, boardId: ids.board, title: 'Ревью', position: 'a2' },
    });
    expect(screen.getAllByRole('region').map((r) => r.getAttribute('aria-labelledby'))).toContain(
      `column-${NEW_COLUMN}`,
    );

    await realtime.emit('column:updated', {
      ...meta(7),
      column: { id: ids.doing, boardId: ids.board, title: 'В процессе', position: 'a1' },
    });
    expect(column('В процессе')).toBeInTheDocument();

    await realtime.emit('card:created', {
      ...meta(8),
      card: card(NEW_CARD, ids.doing, 'Новая', 'a0'),
    });
    expect(titles(column('В процессе'))).toEqual(['Новая']);

    await realtime.emit('card:updated', {
      ...meta(9),
      card: card(ids.auth, ids.todo, 'Вход', 'a0'),
    });
    expect(titles(column('Бэклог'))).toEqual(['Вход', 'CRUD досок']);

    // Позиция 'Zz' меньше 'a0': карточка встаёт в начало целевой колонки
    await realtime.emit('card:moved', {
      ...meta(10),
      card: card(ids.crud, ids.doing, 'CRUD досок', 'Zz'),
    });
    expect(titles(column('Бэклог'))).toEqual(['Вход']);
    expect(titles(column('В процессе'))).toEqual(['CRUD досок', 'Новая']);

    await realtime.emit('card:deleted', { ...meta(11), cardId: NEW_CARD });
    expect(titles(column('В процессе'))).toEqual(['CRUD досок']);

    await realtime.emit('column:deleted', { ...meta(12), columnId: NEW_COLUMN });
    expect(screen.queryByRole('region', { name: 'Ревью' })).not.toBeInTheDocument();

    await realtime.emit('board:updated', {
      ...meta(13),
      board: { id: ids.board, title: 'Портфолио 2' },
    });
    expect(screen.getByRole('navigation', { name: 'Где вы' })).toHaveTextContent('Портфолио 2');

    // Мне сменили роль: кнопки записи пропадают сразу
    expect(screen.getByRole('button', { name: 'Добавить колонку' })).toBeInTheDocument();
    await realtime.emit('members:changed', {
      ...meta(14),
      change: 'updated',
      member: { ...testUser, role: 'viewer' },
    });
    expect(screen.queryByRole('button', { name: 'Добавить колонку' })).not.toBeInTheDocument();
    expect(screen.getByText('Только просмотр')).toBeInTheDocument();

    expect(api.count('GET', BOARD_PATH)).toBe(1);
  });

  it('своё событие ничего не дублирует и сдвигает версию', async () => {
    const { api, realtime } = await openBoard();

    // Своё изменение уже в кэше (по ответу REST): событие о нём не создаёт вторую копию
    await realtime.emit('card:updated', {
      ...meta(6, 'this-tab', testUser.id),
      card: card(ids.auth, ids.todo, 'Авторизация', 'a0'),
    });
    expect(screen.getAllByRole('article', { name: 'Авторизация' })).toHaveLength(1);
    expect(screen.getByText('Синхронизировано · v.6')).toBeInTheDocument();

    // Следующее чужое событие идёт по порядку: перезагрузки нет
    await realtime.emit('card:deleted', { ...meta(7), cardId: ids.crud });
    expect(screen.queryByRole('article', { name: 'CRUD досок' })).not.toBeInTheDocument();
    expect(api.count('GET', BOARD_PATH)).toBe(1);
  });

  it('дубликат пропускает, а при разрыве версий догоняет по дельте без перезагрузки', async () => {
    const journal: BoardEvent[] = [
      {
        type: 'card:updated',
        payload: { ...meta(6), card: card(ids.crud, ids.todo, 'Пропущенное', 'a1') },
      },
      { type: 'card:deleted', payload: { ...meta(7), cardId: ids.auth } },
    ];
    const { api, realtime } = await openBoard('owner', journal);

    await realtime.emit('card:deleted', { ...meta(5), cardId: ids.auth });
    expect(screen.getByRole('article', { name: 'Авторизация' })).toBeInTheDocument();

    // Версия 6 потерялась
    await realtime.emit('card:deleted', { ...meta(7), cardId: ids.auth });
    expect(await screen.findByRole('article', { name: 'Пропущенное' })).toBeInTheDocument();
    expect(screen.queryByRole('article', { name: 'Авторизация' })).not.toBeInTheDocument();
    expect(screen.getByText('Синхронизировано · v.7')).toBeInTheDocument();
    expect(api.requests.find((r) => r.path.endsWith('/changes'))?.query.get('since')).toBe('5');
    expect(api.count('GET', BOARD_PATH)).toBe(1);
  });

  it('после переподключения заходит в комнату снова и догоняет пропущенное по дельте', async () => {
    const missed: BoardEvent[] = [
      { type: 'card:deleted', payload: { ...meta(6), cardId: ids.crud } },
      {
        type: 'column:updated',
        payload: {
          ...meta(7),
          column: { id: ids.doing, boardId: ids.board, title: 'Готово', position: 'a1' },
        },
      },
    ];
    const { api, realtime } = await openBoard('owner', missed);

    await realtime.disconnect();
    realtime.setAck(() => ({ ok: true, version: 7, presence: [] }));
    await realtime.connect();

    expect(realtime.joins).toEqual([ids.board, ids.board]);
    expect(await screen.findByRole('region', { name: 'Готово' })).toBeInTheDocument();
    expect(screen.queryByRole('article', { name: 'CRUD досок' })).not.toBeInTheDocument();
    expect(api.count('GET', BOARD_PATH)).toBe(1);
  });

  it('если пользователя удалили из доски, уводит на /boards с сообщением', async () => {
    const { realtime, router, markRemoved } = await openBoard('editor');
    markRemoved();

    await realtime.emit('members:changed', {
      ...meta(6),
      change: 'removed',
      member: { ...testUser, role: 'editor' },
    });

    await waitFor(() => expect(router.state.location.pathname).toBe('/boards'));
    expect(await screen.findByRole('alert')).toHaveTextContent('Вас удалили из доски «Портфолио».');
    const list = await screen.findByRole('list', { name: 'Ваши доски' });
    expect(within(list).queryByText('Портфолио')).not.toBeInTheDocument();
  });

  it('если доску удалили, уводит на /boards с сообщением', async () => {
    const { realtime, router } = await openBoard('editor');

    await realtime.emit('board:deleted', meta(6));

    await waitFor(() => expect(router.state.location.pathname).toBe('/boards'));
    expect(await screen.findByRole('alert')).toHaveTextContent('Доску «Портфолио» удалили.');
  });

  it('удаление другого участника только обновляет список, со страницы не уводит', async () => {
    const { realtime, router } = await openBoard();

    await realtime.emit('members:changed', {
      ...meta(6),
      change: 'removed',
      member: { id: MARAT.id, name: MARAT.name, email: 'marat@example.com', role: 'editor' },
    });
    expect(router.state.location.pathname).toBe(BOARD_PATH);
  });
});

describe('realtime, перетаскивание и очередь', () => {
  /** Хуки доски без разметки: доска и подписка (очереди нет) */
  async function setup() {
    const api = createFakeFetch(({ method, path }) => {
      if (path === '/auth/refresh') return json(200, session('token'));
      if (method === 'GET' && path === BOARD_PATH) return json(200, boardDetail());
      return json(404, {});
    });
    const realtime = createFakeRealtime();
    realtime.setAck(() => ({ ok: true, version: 5, presence: [] }));
    const queryClient = createQueryClient();
    const client = createApiClient({ baseUrl: API_URL, fetch: api.fetch, clientId: 'this-tab' });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>
        <AuthProvider client={client}>
          <RealtimeProvider createConnection={realtime.create}>
            <MemoryRouter initialEntries={[BOARD_PATH]}>{children}</MemoryRouter>
          </RealtimeProvider>
        </AuthProvider>
      </QueryClientProvider>
    );
    const { result } = renderHook(
      () => ({ board: useBoard(ids.board), live: useBoardRealtime(ids.board) }),
      { wrapper },
    );
    await waitFor(() => expect(result.current.board.data).toBeDefined());
    await realtime.connect();
    const cached = () => queryClient.getQueryData<BoardDetail>(boardKeys.detail(ids.board));
    const order = () => cached()?.columns.map((c) => c.cards.map((x) => x.title));
    return { api, realtime, result, cached, order };
  }

  it('пока карточку тащат, события ждут конца перетаскивания', async () => {
    const { realtime, result, cached, order } = await setup();

    act(() => result.current.live.setDragging(true));
    await realtime.emit('card:deleted', { ...meta(6), cardId: ids.crud });
    expect(order()).toEqual([['Авторизация', 'CRUD досок'], []]);

    act(() => result.current.live.setDragging(false));
    await waitFor(() => expect(order()).toEqual([['Авторизация'], []]));
    expect(cached()?.version).toBe(6);
  });

  it('пока очередь отправляется, события ждут; потом догон по дельте и события по порядку', async () => {
    const response = deferred<Response>();
    const journal: BoardEvent[] = [
      {
        type: 'card:created',
        payload: { ...meta(6), card: card(NEW_COLUMN, ids.todo, 'Чужая', 'a2') },
      },
    ];
    const api = createFakeFetch(({ method, path, query }) => {
      if (path === '/auth/refresh') return json(200, session('token'));
      if (method === 'GET' && path === BOARD_PATH) return json(200, boardDetail());
      if (method === 'POST' && path.endsWith('/cards')) return response.promise;
      if (method === 'GET' && path.endsWith('/changes'))
        return deltaResponse(journal, Number(query.get('since')));
      return json(404, {});
    });
    const realtime = createFakeRealtime();
    realtime.setAck(() => ({ ok: true, version: 5, presence: [] }));
    const { queryClient } = renderApp(BOARD_PATH, api.fetch, realtime);
    await screen.findByRole('article', { name: 'Авторизация' });
    await realtime.connect();
    const cached = () => queryClient.getQueryData<BoardDetail>(boardKeys.detail(ids.board));

    const doing = screen.getByRole('region', { name: 'В работе' });
    fireEvent.click(within(doing).getByRole('button', { name: /Добавить карточку/ }));
    fireEvent.change(within(doing).getByLabelText('Название новой карточки'), {
      target: { value: 'Моя' },
    });
    fireEvent.click(within(doing).getByRole('button', { name: 'Добавить' }));
    expect(within(doing).getByRole('article', { name: 'Моя' })).toBeInTheDocument();
    expect(screen.getByText('Отправка…')).toBeInTheDocument();
    await waitFor(() => expect(api.requests.some((r) => r.path.endsWith('/cards'))).toBe(true));
    const sent = api.requests.find((r) => r.path.endsWith('/cards'));
    const mine = card((sent?.body as { id: string }).id, ids.doing, 'Моя', 'a0');
    journal.push({
      type: 'card:created',
      payload: { ...meta(7, 'this-tab', testUser.id), card: mine },
    });

    // Пока запрос в пути: чужая карточка (v6) и событие о нашей же (v7) ждут
    for (const event of journal) await realtime.emit(event.type, event.payload as never);
    expect(cached()?.version).toBe(5);
    expect(screen.queryByRole('article', { name: 'Чужая' })).not.toBeInTheDocument();

    response.resolve(json(201, mine));

    // Очередь опустела → дельта с версии 5 → обе версии, карточка одна, без перезагрузки
    await waitFor(() => expect(cached()?.version).toBe(7));
    expect(screen.getByRole('article', { name: 'Чужая' })).toBeInTheDocument();
    expect(within(doing).getAllByRole('article', { name: 'Моя' })).toHaveLength(1);
    expect(screen.getByText('Синхронизировано · v.7')).toBeInTheDocument();
    expect(api.requests.find((r) => r.path.endsWith('/changes'))?.query.get('since')).toBe('5');
    expect(api.count('GET', BOARD_PATH)).toBe(1);
  });
});
