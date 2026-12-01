import { QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, renderHook, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import { createApiClient } from '../../api/client';
import type { BoardDetail, BoardRole, Card } from '../../api/types';
import { createQueryClient } from '../../app/query-client';
import { AuthProvider } from '../../auth/AuthProvider';
import type { ChangeMeta } from '../../realtime/events';
import { RealtimeProvider } from '../../realtime/RealtimeProvider';
import { API_URL, createFakeFetch, deferred, json, session, testUser } from '../../test/fake-api';
import { boardDetail, boardSummaries, ids } from '../../test/fake-boards';
import { createFakeRealtime } from '../../test/fake-realtime';
import { renderApp } from '../../test/render-app';
import { boardKeys, useBoard, useMoveCard } from './queries';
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

/** Доска версии 5 открыта, сокет подключён и зашёл в комнату */
async function openBoard(role: BoardRole = 'owner') {
  let removed = false;
  const api = createFakeFetch(({ method, path }) => {
    if (path === '/auth/refresh') return json(200, session('token'));
    if (method === 'GET' && path === BOARD_PATH) return json(200, boardDetail(role));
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

  it('свои события не применяет повторно, но учитывает их версию', async () => {
    const { api, realtime } = await openBoard();

    await realtime.emit('card:created', {
      ...meta(6, 'this-tab', testUser.id),
      card: card(NEW_CARD, ids.doing, 'Моя карточка', 'a0'),
    });
    expect(screen.queryByRole('article', { name: 'Моя карточка' })).not.toBeInTheDocument();

    // Следующее чужое событие идёт по порядку: перезагрузки нет
    await realtime.emit('card:deleted', { ...meta(7), cardId: ids.crud });
    expect(screen.queryByRole('article', { name: 'CRUD досок' })).not.toBeInTheDocument();
    expect(api.count('GET', BOARD_PATH)).toBe(1);
  });

  it('дубликат пропускает, а при разрыве версий перезагружает доску', async () => {
    const { api, realtime } = await openBoard();

    await realtime.emit('card:deleted', { ...meta(5), cardId: ids.auth });
    expect(screen.getByRole('article', { name: 'Авторизация' })).toBeInTheDocument();
    expect(api.count('GET', BOARD_PATH)).toBe(1);

    // Версия 6 потерялась
    await realtime.emit('card:deleted', { ...meta(7), cardId: ids.auth });
    await waitFor(() => expect(api.count('GET', BOARD_PATH)).toBe(2));
  });

  it('после переподключения заходит в комнату снова и догоняет пропущенное', async () => {
    const { api, realtime } = await openBoard();

    await realtime.disconnect();
    realtime.setAck(() => ({ ok: true, version: 7, presence: [] }));
    await realtime.connect();

    expect(realtime.joins).toEqual([ids.board, ids.board]);
    await waitFor(() => expect(api.count('GET', BOARD_PATH)).toBe(2));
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

describe('realtime и перетаскивание', () => {
  /** Хуки страницы доски без разметки: доска, перенос и подписка */
  async function setup() {
    const moveResponse = deferred<Response>();
    const api = createFakeFetch(({ method, path }) => {
      if (path === '/auth/refresh') return json(200, session('token'));
      if (method === 'GET' && path === BOARD_PATH) return json(200, boardDetail());
      if (method === 'POST' && path.endsWith('/move')) return moveResponse.promise;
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
      () => ({
        board: useBoard(ids.board),
        move: useMoveCard(ids.board),
        live: useBoardRealtime(ids.board),
      }),
      { wrapper },
    );
    await waitFor(() => expect(result.current.board.data).toBeDefined());
    await realtime.connect();
    const cached = () => queryClient.getQueryData<BoardDetail>(boardKeys.detail(ids.board));
    const order = () => cached()?.columns.map((c) => c.cards.map((x) => x.title));
    return { api, realtime, result, moveResponse, cached, order };
  }

  it('пока в очереди есть перенос, события ждут и применяются после', async () => {
    const { api, realtime, result, moveResponse, cached, order } = await setup();

    act(() =>
      result.current.move.mutate({
        cardId: ids.auth,
        columnId: ids.doing,
        afterCardId: null,
        beforeCardId: null,
      }),
    );
    await waitFor(() => expect(order()).toEqual([['CRUD досок'], ['Авторизация']]));

    // Пока ждём ответа: чужая карточка (v6) и событие о нашем же переносе (v7)
    await realtime.emit('card:created', {
      ...meta(6),
      card: card(NEW_CARD, ids.todo, 'Чужая', 'a2'),
    });
    await realtime.emit('card:moved', {
      ...meta(7, 'this-tab', testUser.id),
      card: card(ids.auth, ids.doing, 'Авторизация', 'a0'),
    });
    // Ничего не применилось и не выдернуло оптимистичное состояние
    expect(order()).toEqual([['CRUD досок'], ['Авторизация']]);
    expect(cached()?.version).toBe(5);

    moveResponse.resolve(json(200, card(ids.auth, ids.doing, 'Авторизация', 'a0')));
    await waitFor(() => expect(cached()?.version).toBe(7));
    expect(order()).toEqual([['CRUD досок', 'Чужая'], ['Авторизация']]);
    expect(api.count('GET', BOARD_PATH)).toBe(1);
  });

  it('пока карточку тащат, события ждут конца перетаскивания', async () => {
    const { realtime, result, cached, order } = await setup();

    act(() => result.current.live.setDragging(true));
    await realtime.emit('card:deleted', { ...meta(6), cardId: ids.crud });
    expect(order()).toEqual([['Авторизация', 'CRUD досок'], []]);

    act(() => result.current.live.setDragging(false));
    await waitFor(() => expect(order()).toEqual([['Авторизация'], []]));
    expect(cached()?.version).toBe(6);
  });
});
