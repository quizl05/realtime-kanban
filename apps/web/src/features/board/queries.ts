import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo } from 'react';
import * as boardsApi from '../../api/boards';
import { ApiError } from '../../api/client';
import type { BoardDetail, BoardSummary, Card, Column } from '../../api/types';
import { useAuth } from '../../auth/AuthProvider';
import { useBoardOps, useOpQueue } from '../../offline/OpQueueProvider';
import type { CardMove } from './move-card';
import { applyOps, type NewOp, pendingCardIds, type QueuedOp } from './ops';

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

/**
 * Доска, какой её видит пользователь: серверный снимок из кэша плюс неотправленные операции
 * очереди. Снимок (и его version) остаётся серверным, оптимистичные правки — поверх.
 */
export function useBoardView(boardId: string) {
  const query = useBoard(boardId);
  const ops = useBoardOps(boardId);
  const board = useMemo(
    () => (query.data ? applyOps(query.data, ops) : undefined),
    [query.data, ops],
  );
  const pendingCards = useMemo(() => pendingCardIds(ops), [ops]);
  return { query, board, ops, pendingCards };
}

/**
 * Записи колонок и карточек: только постановка в очередь. Онлайн и офлайн одинаково —
 * операция сразу видна на доске, а уходит на сервер по очереди, по одной.
 * Создаваемые колонки и карточки получают id здесь, на клиенте.
 */
export function useBoardActions(boardId: string) {
  const queue = useOpQueue();
  return useMemo(() => {
    const enqueue = (op: NewOp) =>
      queue?.enqueue({
        ...op,
        opId: crypto.randomUUID(),
        boardId,
        createdAt: Date.now(),
      } as QueuedOp);
    return {
      createColumn: (title: string) =>
        enqueue({
          type: 'column:create',
          params: { columnId: crypto.randomUUID(), title },
          subject: title,
        }),
      renameColumn: (column: Column, title: string) =>
        enqueue({
          type: 'column:rename',
          params: { columnId: column.id, title },
          subject: column.title,
        }),
      deleteColumn: (column: Column) =>
        enqueue({ type: 'column:delete', params: { columnId: column.id }, subject: column.title }),
      createCard: (columnId: string, title: string) =>
        enqueue({
          type: 'card:create',
          params: { cardId: crypto.randomUUID(), columnId, title },
          subject: title,
        }),
      renameCard: (card: Card, title: string) =>
        enqueue({ type: 'card:rename', params: { cardId: card.id, title }, subject: card.title }),
      deleteCard: (card: Card) =>
        enqueue({ type: 'card:delete', params: { cardId: card.id }, subject: card.title }),
      moveCard: (move: CardMove, title: string) =>
        enqueue({ type: 'card:move', params: move, subject: title }),
    };
  }, [queue, boardId]);
}
