import { useQuery } from '@tanstack/react-query';
import { demoBoard } from './demo-board';
import type { Board } from './types';

export const boardQueryKey = (boardId: string) => ['board', boardId] as const;

/** Пока API нет, отдаёт статичную доску. Позже queryFn заменится на запрос к /boards/:id. */
export function useBoard(boardId: string) {
  return useQuery({
    queryKey: boardQueryKey(boardId),
    queryFn: (): Promise<Board> => Promise.resolve({ ...demoBoard, id: boardId }),
    staleTime: Infinity,
  });
}
