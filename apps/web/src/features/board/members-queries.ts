import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import * as boardsApi from '../../api/boards';
import { ApiError } from '../../api/client';
import type { AddMemberInput, BoardRole, BoardSummary, Member } from '../../api/types';
import { useAuth } from '../../auth/AuthProvider';
import { boardKeys } from './queries';

export const membersKey = (boardId: string) => [...boardKeys.all, 'members', boardId] as const;

export function useMembers(boardId: string, enabled = true) {
  const { client } = useAuth();
  return useQuery({
    queryKey: membersKey(boardId),
    queryFn: ({ signal }) => boardsApi.listMembers(client, boardId, signal),
    enabled,
    retry: (count, error) => !(error instanceof ApiError && error.status < 500) && count < 1,
  });
}

export function useAddMember(boardId: string) {
  const { client } = useAuth();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: AddMemberInput) => boardsApi.addMember(client, boardId, input),
    onSuccess: (member) =>
      queryClient.setQueryData<Member[]>(membersKey(boardId), (members) =>
        members ? [...members, member] : members,
      ),
  });
}

export function useUpdateMemberRole(boardId: string) {
  const { client, state } = useAuth();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ userId, role }: { userId: string; role: BoardRole }) =>
      boardsApi.updateMemberRole(client, boardId, userId, role),
    onSuccess: (updated) => {
      queryClient.setQueryData<Member[]>(membersKey(boardId), (members) =>
        members?.map((m) => (m.id === updated.id ? updated : m)),
      );
      // Owner сменил роль себе: права на доске изменились, перечитываем доску и список
      if (state.status === 'authenticated' && updated.id === state.user.id) {
        void queryClient.invalidateQueries({ queryKey: boardKeys.detail(boardId) });
        void queryClient.invalidateQueries({ queryKey: boardKeys.list() });
      }
    },
  });
}

export function useRemoveMember(boardId: string) {
  const { client } = useAuth();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (userId: string) => boardsApi.removeMember(client, boardId, userId),
    onSuccess: (_, userId) =>
      queryClient.setQueryData<Member[]>(membersKey(boardId), (members) =>
        members?.filter((m) => m.id !== userId),
      ),
  });
}

/** Выход из доски. Кэш доски чистит вызывающий код после перехода на /boards */
export function useLeaveBoard(boardId: string) {
  const { client, state } = useAuth();
  const queryClient = useQueryClient();
  const userId = state.status === 'authenticated' ? state.user.id : '';
  return useMutation({
    mutationFn: () => boardsApi.removeMember(client, boardId, userId),
    onSuccess: () =>
      queryClient.setQueryData<BoardSummary[]>(boardKeys.list(), (boards) =>
        boards?.filter((b) => b.id !== boardId),
      ),
  });
}

/** Убирает из кэша доску, к которой больше нет доступа */
export function forgetBoard(queryClient: ReturnType<typeof useQueryClient>, boardId: string) {
  queryClient.removeQueries({ queryKey: boardKeys.detail(boardId) });
  queryClient.removeQueries({ queryKey: membersKey(boardId) });
}
