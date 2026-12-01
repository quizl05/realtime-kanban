import { type QueryClient, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef } from 'react';
import * as boardsApi from '../../api/boards';
import { ApiError } from '../../api/client';
import type { BoardDetail, BoardSummary, Card, ColumnWithCards } from '../../api/types';
import { useAuth } from '../../auth/AuthProvider';
import { applyCardMove, type CardMove } from './move-card';

export const boardKeys = {
  all: ['boards'] as const,
  list: () => [...boardKeys.all, 'list'] as const,
  detail: (boardId: string) => [...boardKeys.all, 'detail', boardId] as const,
};

/** Ошибки 4xx (нет доступа, не найдено) повтором не исправить, повторяем только сеть и 5xx */
function retryTransient(failureCount: number, error: Error): boolean {
  if (error instanceof ApiError && error.status < 500) return false;
  return failureCount < 1;
}

export function useBoards() {
  const { client } = useAuth();
  return useQuery({
    queryKey: boardKeys.list(),
    queryFn: ({ signal }) => boardsApi.listBoards(client, signal),
    retry: retryTransient,
  });
}

export function useBoard(boardId: string) {
  const { client } = useAuth();
  return useQuery({
    queryKey: boardKeys.detail(boardId),
    queryFn: ({ signal }) => boardsApi.getBoard(client, boardId, signal),
    retry: retryTransient,
  });
}

export function useCreateBoard() {
  const { client } = useAuth();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (title: string) => boardsApi.createBoard(client, { title }),
    onSuccess: (board) => {
      queryClient.setQueryData<BoardSummary[]>(boardKeys.list(), (boards) =>
        boards ? [...boards, board] : boards,
      );
      // Новая доска пуста: кладём её в кэш, чтобы страница доски открылась сразу, без загрузки
      queryClient.setQueryData<BoardDetail>(boardKeys.detail(board.id), {
        ...board,
        version: 0,
        columns: [],
      });
    },
  });
}

/** Точечно меняет доску в кэше по ответу сервера, без перезагрузки всей доски */
function updateColumns(
  queryClient: QueryClient,
  boardId: string,
  update: (columns: ColumnWithCards[]) => ColumnWithCards[],
) {
  queryClient.setQueryData<BoardDetail>(boardKeys.detail(boardId), (board) =>
    board ? { ...board, columns: update(board.columns) } : board,
  );
}

export function useCreateColumn(boardId: string) {
  const { client } = useAuth();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (title: string) => boardsApi.createColumn(client, boardId, { title }),
    onSuccess: (column) =>
      updateColumns(queryClient, boardId, (columns) => [...columns, { ...column, cards: [] }]),
  });
}

export function useRenameColumn(boardId: string) {
  const { client } = useAuth();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ columnId, title }: { columnId: string; title: string }) =>
      boardsApi.renameColumn(client, boardId, columnId, { title }),
    onSuccess: (renamed) =>
      updateColumns(queryClient, boardId, (columns) =>
        columns.map((column) =>
          column.id === renamed.id ? { ...renamed, cards: column.cards } : column,
        ),
      ),
  });
}

export function useDeleteColumn(boardId: string) {
  const { client } = useAuth();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (columnId: string) => boardsApi.deleteColumn(client, boardId, columnId),
    onSuccess: (_, columnId) =>
      updateColumns(queryClient, boardId, (columns) => columns.filter((c) => c.id !== columnId)),
  });
}

export function useCreateCard(boardId: string) {
  const { client } = useAuth();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ columnId, title }: { columnId: string; title: string }) =>
      boardsApi.createCard(client, boardId, columnId, { title }),
    onSuccess: (card) =>
      updateColumns(queryClient, boardId, (columns) =>
        columns.map((column) =>
          column.id === card.columnId ? { ...column, cards: [...column.cards, card] } : column,
        ),
      ),
  });
}

export function useRenameCard(boardId: string) {
  const { client } = useAuth();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ cardId, title }: { cardId: string; title: string }) =>
      boardsApi.renameCard(client, boardId, cardId, { title }),
    onSuccess: (renamed) =>
      updateColumns(queryClient, boardId, (columns) =>
        columns.map((column) => ({
          ...column,
          cards: column.cards.map((card) => (card.id === renamed.id ? renamed : card)),
        })),
      ),
  });
}

export const moveCardKey = (boardId: string) =>
  [...boardKeys.detail(boardId), 'move-card'] as const;

interface MoveContext {
  snapshot: BoardDetail | undefined;
}

interface UseMoveCardOptions {
  /** Вызывается на каждую неудачную попытку, даже если следом уже ушёл новый перенос */
  onMoveError?: (error: Error) => void;
}

/**
 * Перенос карточки с оптимистичным обновлением.
 *
 * Все переносы на доске идут через одну очередь (scope): следующий запрос уходит только
 * после ответа на предыдущий, поэтому быстрые переносы не перегоняют друг друга, а соседи
 * для каждого запроса совпадают с тем, что к его моменту уже записано на сервере.
 * onMutate при этом срабатывает сразу, и карточка переезжает в кэше без ожидания очереди.
 */
export function useMoveCard(boardId: string, { onMoveError }: UseMoveCardOptions = {}) {
  const { client } = useAuth();
  const queryClient = useQueryClient();
  const key = boardKeys.detail(boardId);
  const reloadAfterQueue = useRef(false);

  /** Сколько переносов на доске ещё ждут ответа (включая текущий) */
  const pendingMoves = (cardId?: string) =>
    queryClient
      .getMutationCache()
      .findAll({ mutationKey: moveCardKey(boardId), status: 'pending' })
      .filter((m) => !cardId || (m.state.variables as CardMove | undefined)?.cardId === cardId)
      .length;

  return useMutation<Card, Error, CardMove, MoveContext>({
    mutationKey: moveCardKey(boardId),
    scope: { id: `move-card:${boardId}` },
    mutationFn: ({ cardId, ...body }) => boardsApi.moveCard(client, boardId, cardId, body),
    onMutate: async (move) => {
      // Иначе ответ уже идущей загрузки доски перезапишет оптимистичное состояние
      await queryClient.cancelQueries({ queryKey: key });
      const snapshot = queryClient.getQueryData<BoardDetail>(key);
      updateColumns(queryClient, boardId, (columns) => applyCardMove(columns, move));
      return { snapshot };
    },
    onSuccess: (card) => {
      // Если эту карточку уже перенесли ещё раз, позицию подставит ответ на тот перенос
      if (pendingMoves(card.id) > 1) return;
      updateColumns(queryClient, boardId, (columns) =>
        columns.map((column) => ({
          ...column,
          cards: column.cards.map((c) => (c.id === card.id ? card : c)),
        })),
      );
    },
    onError: (error, _move, context) => {
      onMoveError?.(error);
      const othersPending = pendingMoves() > 1;
      // Снимок верен, только пока после этого переноса не было других: иначе он затёр бы их
      if (context && !othersPending) queryClient.setQueryData(key, context.snapshot);
      // 409: соседи на сервере изменились, 404: карточку или колонку уже удалили.
      // Если в очереди есть ещё переносы, кэш после отката тоже нельзя считать верным.
      const stale = error instanceof ApiError && (error.status === 409 || error.status === 404);
      if (stale || othersPending) reloadAfterQueue.current = true;
    },
    onSettled: () => {
      // Перезагружаем доску только после ответа на последний перенос в очереди: иначе ответ
      // сервера придёт раньше, чем применятся оставшиеся переносы, и итог разойдётся с ним
      if (!reloadAfterQueue.current || pendingMoves() > 1) return;
      reloadAfterQueue.current = false;
      void queryClient.invalidateQueries({ queryKey: key });
    },
  });
}

export function useDeleteCard(boardId: string) {
  const { client } = useAuth();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (cardId: string) => boardsApi.deleteCard(client, boardId, cardId),
    onSuccess: (_, cardId) =>
      updateColumns(queryClient, boardId, (columns) =>
        columns.map((column) => ({
          ...column,
          cards: column.cards.filter((card) => card.id !== cardId),
        })),
      ),
  });
}
