import type { ApiClient } from './client';
import type {
  AddMemberInput,
  BoardChanges,
  BoardDetail,
  BoardRole,
  BoardSummary,
  Member,
  TitleInput,
} from './types';

const seg = encodeURIComponent;

export function listBoards(client: ApiClient, signal?: AbortSignal): Promise<BoardSummary[]> {
  return client.request<BoardSummary[]>('/boards', signal ? { signal } : {});
}

export function createBoard(client: ApiClient, input: TitleInput): Promise<BoardSummary> {
  return client.request<BoardSummary>('/boards', { method: 'POST', body: input });
}

export function getBoard(
  client: ApiClient,
  boardId: string,
  signal?: AbortSignal,
): Promise<BoardDetail> {
  return client.request<BoardDetail>(`/boards/${seg(boardId)}`, signal ? { signal } : {});
}

/**
 * Изменения доски после версии since (дельта для догона). 410 RESYNC_REQUIRED — журнал
 * уже не покрывает этот промежуток, доску надо перечитать целиком.
 * Записи колонок и карточек идут через офлайн-очередь (features/board/ops.ts).
 */
export function getChanges(
  client: ApiClient,
  boardId: string,
  since: number,
  signal?: AbortSignal,
): Promise<BoardChanges> {
  return client.request<BoardChanges>(
    `/boards/${seg(boardId)}/changes?since=${since}`,
    signal ? { signal } : {},
  );
}

export function listMembers(
  client: ApiClient,
  boardId: string,
  signal?: AbortSignal,
): Promise<Member[]> {
  return client.request<Member[]>(`/boards/${seg(boardId)}/members`, signal ? { signal } : {});
}

export function addMember(
  client: ApiClient,
  boardId: string,
  input: AddMemberInput,
): Promise<Member> {
  return client.request<Member>(`/boards/${seg(boardId)}/members`, { method: 'POST', body: input });
}

export function updateMemberRole(
  client: ApiClient,
  boardId: string,
  userId: string,
  role: BoardRole,
): Promise<Member> {
  return client.request<Member>(`/boards/${seg(boardId)}/members/${seg(userId)}`, {
    method: 'PATCH',
    body: { role },
  });
}

/** Удалить участника; со своим id — выйти из доски */
export async function removeMember(
  client: ApiClient,
  boardId: string,
  userId: string,
): Promise<void> {
  await client.request<null>(`/boards/${seg(boardId)}/members/${seg(userId)}`, {
    method: 'DELETE',
  });
}
