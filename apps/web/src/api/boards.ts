import type { ApiClient } from './client';
import type {
  AddMemberInput,
  BoardDetail,
  BoardRole,
  BoardSummary,
  Card,
  Column,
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

export function createColumn(
  client: ApiClient,
  boardId: string,
  input: TitleInput,
): Promise<Column> {
  return client.request<Column>(`/boards/${seg(boardId)}/columns`, {
    method: 'POST',
    body: input,
  });
}

export function renameColumn(
  client: ApiClient,
  boardId: string,
  columnId: string,
  input: TitleInput,
): Promise<Column> {
  return client.request<Column>(`/boards/${seg(boardId)}/columns/${seg(columnId)}`, {
    method: 'PATCH',
    body: input,
  });
}

export async function deleteColumn(
  client: ApiClient,
  boardId: string,
  columnId: string,
): Promise<void> {
  await client.request<null>(`/boards/${seg(boardId)}/columns/${seg(columnId)}`, {
    method: 'DELETE',
  });
}

export function createCard(
  client: ApiClient,
  boardId: string,
  columnId: string,
  input: TitleInput,
): Promise<Card> {
  return client.request<Card>(`/boards/${seg(boardId)}/columns/${seg(columnId)}/cards`, {
    method: 'POST',
    body: input,
  });
}

export function renameCard(
  client: ApiClient,
  boardId: string,
  cardId: string,
  input: TitleInput,
): Promise<Card> {
  return client.request<Card>(`/boards/${seg(boardId)}/cards/${seg(cardId)}`, {
    method: 'PATCH',
    body: input,
  });
}

export async function deleteCard(
  client: ApiClient,
  boardId: string,
  cardId: string,
): Promise<void> {
  await client.request<null>(`/boards/${seg(boardId)}/cards/${seg(cardId)}`, {
    method: 'DELETE',
  });
}

export interface MoveCardInput {
  columnId: string;
  afterCardId: string | null;
  beforeCardId: string | null;
}

export function moveCard(
  client: ApiClient,
  boardId: string,
  cardId: string,
  input: MoveCardInput,
): Promise<Card> {
  return client.request<Card>(`/boards/${seg(boardId)}/cards/${seg(cardId)}/move`, {
    method: 'POST',
    body: input,
  });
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
