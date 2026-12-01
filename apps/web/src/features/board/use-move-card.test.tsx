import { QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { createApiClient } from '../../api/client';
import type { BoardDetail, Card } from '../../api/types';
import { createQueryClient } from '../../app/query-client';
import { AuthProvider } from '../../auth/AuthProvider';
import {
  API_URL,
  createFakeFetch,
  deferred,
  type FakeRequest,
  json,
  session,
} from '../../test/fake-api';
import { boardDetail, ids } from '../../test/fake-boards';
import { moveErrorMessage } from './error-message';
import type { CardMove } from './move-card';
import { boardKeys, useBoard, useMoveCard } from './queries';

const BOARD_PATH = `/boards/${ids.board}`;
const movePath = (cardId: string) => `${BOARD_PATH}/cards/${cardId}/move`;

/** «Авторизация» из «Бэклога» в пустую колонку «В работе» */
const toDoing: CardMove = {
  cardId: ids.auth,
  columnId: ids.doing,
  afterCardId: null,
  beforeCardId: null,
};

const movedCard = (cardId: string, columnId: string, position: string): Card => ({
  id: cardId,
  columnId,
  title: cardId === ids.auth ? 'Авторизация' : 'CRUD досок',
  position,
});

const order = (board: BoardDetail | undefined) =>
  board?.columns.map((c) => c.cards.map((card) => card.id));

/**
 * Хук переноса вместе с useBoard: доска наблюдается, как на странице,
 * поэтому invalidateQueries действительно перезагружает её с «сервера».
 */
async function setup(
  handler: (request: FakeRequest) => Response | Promise<Response>,
  serverBoard: () => BoardDetail = () => boardDetail(),
  /** Если вернёт промис, загрузка доски повиснет на нём */
  heldLoad: () => Promise<Response> | null = () => null,
) {
  const api = createFakeFetch((request) => {
    if (request.path === '/auth/refresh') return json(200, session('token'));
    if (request.method === 'GET' && request.path === BOARD_PATH)
      return heldLoad() ?? json(200, serverBoard());
    return handler(request);
  });
  const queryClient = createQueryClient();
  const client = createApiClient({ baseUrl: API_URL, fetch: api.fetch });
  const onMoveError = vi.fn();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>
      <AuthProvider client={client}>{children}</AuthProvider>
    </QueryClientProvider>
  );
  const { result } = renderHook(
    () => ({ board: useBoard(ids.board), move: useMoveCard(ids.board, { onMoveError }) }),
    { wrapper },
  );
  await waitFor(() => expect(result.current.board.data).toBeDefined());
  const cached = () => queryClient.getQueryData<BoardDetail>(boardKeys.detail(ids.board));
  return { api, queryClient, result, cached, onMoveError };
}

describe('перенос карточки: оптимистичное обновление', () => {
  it('сразу перекладывает карточку и подставляет позицию из ответа сервера', async () => {
    const response = deferred<Response>();
    const { api, result, cached } = await setup(() => response.promise);

    act(() => result.current.move.mutate(toDoing));

    // Ответа ещё нет, а карточка уже в новой колонке
    await waitFor(() => expect(order(cached())).toEqual([[ids.crud], [ids.auth]]));
    expect(api.requests.find((r) => r.path === movePath(ids.auth))?.body).toEqual({
      columnId: ids.doing,
      afterCardId: null,
      beforeCardId: null,
    });

    response.resolve(json(200, movedCard(ids.auth, ids.doing, 'a0V')));
    await waitFor(() => expect(result.current.move.isSuccess).toBe(true));
    expect(cached()?.columns[1]?.cards[0]).toEqual(movedCard(ids.auth, ids.doing, 'a0V'));
  });

  it('отменяет идущую загрузку доски, чтобы она не затёрла перенос', async () => {
    let held: Promise<Response> | null = null;
    const { api, queryClient, result, cached } = await setup(
      ({ method, path }) =>
        method === 'POST' && path === movePath(ids.auth)
          ? json(200, movedCard(ids.auth, ids.doing, 'a0V'))
          : json(404, {}),
      () => boardDetail(),
      () => held,
    );
    // Следующая загрузка доски повиснет со старым порядком
    const staleLoad = deferred<Response>();
    held = staleLoad.promise;

    act(() => {
      void queryClient.invalidateQueries({ queryKey: boardKeys.detail(ids.board) });
      result.current.move.mutate(toDoing);
    });
    await waitFor(() => expect(result.current.move.isSuccess).toBe(true));
    expect(api.count('GET', BOARD_PATH)).toBe(2);

    // Старый ответ приходит после переноса и уже ничего не меняет
    staleLoad.resolve(json(200, boardDetail()));
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(order(cached())).toEqual([[ids.crud], [ids.auth]]);
  });

  it('при ошибке откатывает кэш к снимку и сообщает об ошибке', async () => {
    const { result, cached, onMoveError } = await setup(() =>
      json(500, { message: 'Internal Server Error' }),
    );
    const before = cached();

    act(() => result.current.move.mutate(toDoing));

    await waitFor(() => expect(result.current.move.isError).toBe(true));
    expect(cached()).toEqual(before);
    expect(onMoveError).toHaveBeenCalledTimes(1);
    expect(moveErrorMessage(onMoveError.mock.calls[0]?.[0])).toBe(
      'Не удалось перенести карточку, она вернулась на место. Попробуйте ещё раз.',
    );
  });

  it('при 409 перезагружает доску с сервера', async () => {
    // На сервере кто-то уже перенёс «CRUD досок» в «В работе»
    let server = boardDetail();
    const { api, result, cached, onMoveError } = await setup(
      () => json(409, { message: 'Neighbour cards are not adjacent, reload the board' }),
      () => server,
    );
    expect(api.count('GET', BOARD_PATH)).toBe(1);
    server = boardDetail();
    const [backlog, doing] = server.columns;
    if (backlog && doing) {
      const crud = backlog.cards.pop();
      if (crud) doing.cards.push({ ...crud, columnId: ids.doing });
    }

    act(() => result.current.move.mutate(toDoing));

    await waitFor(() => expect(api.count('GET', BOARD_PATH)).toBe(2));
    await waitFor(() => expect(order(cached())).toEqual([[ids.auth], [ids.crud]]));
    expect(moveErrorMessage(onMoveError.mock.calls[0]?.[0])).toContain(
      'Загрузили актуальный порядок',
    );
  });

  it('быстрые переносы идут по очереди и сходятся с сервером', async () => {
    const first = deferred<Response>();
    const { api, result, cached } = await setup(({ path, body }) => {
      if (path !== movePath(ids.auth)) return json(404, {});
      const { columnId } = body as { columnId: string };
      return columnId === ids.doing
        ? first.promise
        : json(200, movedCard(ids.auth, ids.todo, 'a2'));
    });

    // Туда и сразу обратно, в конец «Бэклога»
    act(() => {
      result.current.move.mutate(toDoing);
      result.current.move.mutate({
        cardId: ids.auth,
        columnId: ids.todo,
        afterCardId: ids.crud,
        beforeCardId: null,
      });
    });

    // Оба переноса уже в кэше, но второй запрос ждёт ответа на первый
    await waitFor(() => expect(order(cached())).toEqual([[ids.crud, ids.auth], []]));
    expect(api.count('POST', movePath(ids.auth))).toBe(1);

    first.resolve(json(200, movedCard(ids.auth, ids.doing, 'a0')));
    await waitFor(() => expect(api.count('POST', movePath(ids.auth))).toBe(2));
    await waitFor(() => expect(result.current.move.isSuccess).toBe(true));

    // Ответ на первый перенос не вернул карточку в «В работе»
    expect(order(cached())).toEqual([[ids.crud, ids.auth], []]);
    expect(cached()?.columns[0]?.cards[1]).toEqual(movedCard(ids.auth, ids.todo, 'a2'));
  });
});
