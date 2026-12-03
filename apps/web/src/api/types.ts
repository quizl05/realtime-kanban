// Типы ответов API. Источник правды — Zod-схемы в apps/api (modules/auth, plugins/errors);
// здесь описано только то, что нужно фронту.

export interface PublicUser {
  id: string;
  email: string;
  name: string;
}

export interface AuthResponse {
  accessToken: string;
  user: PublicUser;
}

export interface LoginInput {
  email: string;
  password: string;
}

export interface RegisterInput extends LoginInput {
  name: string;
}

/** Единый формат ошибки API */
export interface ErrorResponse {
  statusCode: number;
  error: string;
  /** Машинный код причины (ErrorCode в apps/api/src/lib/http-error.ts) */
  code?: string;
  message: string;
  details?: { path: string; message: string }[];
  path: string;
  timestamp: string;
}

// — Доски, колонки, карточки (apps/api/src/modules/boards/boards.schemas.ts) —

/** Роль текущего пользователя на доске, приходит в каждом ответе с доской */
export type BoardRole = 'owner' | 'editor' | 'viewer';

/** Элемент списка GET /boards и ответ POST /boards */
export interface BoardSummary {
  id: string;
  title: string;
  role: BoardRole;
}

export interface Card {
  id: string;
  columnId: string;
  title: string;
  /** Ключ fractional indexing; сервер уже отдаёт карточки по порядку */
  position: string;
}

export interface Column {
  id: string;
  boardId: string;
  title: string;
  position: string;
}

export interface ColumnWithCards extends Column {
  cards: Card[];
}

/** Ответ GET /boards/:boardId: колонки и карточки уже отсортированы по position */
export interface BoardDetail extends BoardSummary {
  /** Растёт на 1 при каждом изменении доски; по ней сверяются realtime-события */
  version: number;
  columns: ColumnWithCards[];
}

/** Тело создания и переименования доски, колонки и карточки */
export interface TitleInput {
  title: string;
}

// — Участники доски (apps/api/src/modules/boards/members.schemas.ts) —

export interface Member {
  id: string;
  name: string;
  email: string;
  role: BoardRole;
}

/** Добавить можно только editor или viewer; owner назначается сменой роли */
export type AssignableRole = Exclude<BoardRole, 'owner'>;

export interface AddMemberInput {
  email: string;
  role: AssignableRole;
}

// — Журнал изменений (GET /boards/:boardId/changes, Этап 4) —

/** Строка журнала: payload — то же событие, что приходит в сокет */
export interface BoardChange {
  version: number;
  type: string;
  entityId: string;
  actorId: string;
  createdAt: string;
  payload: Record<string, unknown>;
}

export interface BoardChanges {
  currentVersion: number;
  /** По возрастанию версии, не больше 500 за запрос */
  changes: BoardChange[];
  /** Есть ещё: повторить запрос с версией последнего изменения */
  hasMore: boolean;
}
