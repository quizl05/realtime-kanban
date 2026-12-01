import { type QueryClient, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import * as boardsApi from '../../api/boards';
import { ApiError } from '../../api/client';
import type { BoardDetail, BoardSummary, ColumnWithCards } from '../../api/types';
import { useAuth } from '../../auth/AuthProvider';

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
      queryClient.setQueryData<BoardDetail>(boardKeys.detail(board.id), { ...board, columns: [] });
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
