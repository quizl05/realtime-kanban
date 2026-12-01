import { z } from 'zod';

const title = z.string().trim().min(1).max(200);
const role = z.enum(['owner', 'editor', 'viewer']);

// — params —
export const boardParams = z.object({ boardId: z.uuid() });
export const columnParams = boardParams.extend({ columnId: z.uuid() });
export const cardParams = boardParams.extend({ cardId: z.uuid() });

// — body —
export const titleBody = z.object({ title });

/**
 * Создание колонки или карточки. id задаёт клиент (необязательно): так карточку, созданную
 * офлайн, можно сразу переносить и редактировать, а повтор запроса не создаст дубль
 */
export const createEntityBody = titleBody.extend({ id: z.uuid().optional() });

export const moveCardBody = z.object({
  columnId: z.uuid(),
  /** Карточка, после которой встать; null — в начало колонки */
  afterCardId: z.uuid().nullable(),
  /** Карточка, перед которой встать; null — в конец колонки */
  beforeCardId: z.uuid().nullable(),
});

// — querystring —

/** Дельта: изменения после этой версии доски */
export const changesQuery = z.object({ since: z.coerce.number().int().nonnegative() });

// — responses —
export const cardSchema = z.object({
  id: z.uuid(),
  columnId: z.uuid(),
  title: z.string(),
  position: z.string(),
});

export const columnSchema = z.object({
  id: z.uuid(),
  boardId: z.uuid(),
  title: z.string(),
  position: z.string(),
});

export const boardSummarySchema = z.object({
  id: z.uuid(),
  title: z.string(),
  role,
});

export const boardDetailSchema = boardSummarySchema.extend({
  /** Версия доски: растёт на 1 при каждом изменении, по ней клиент сверяет realtime-события */
  version: z.number().int().nonnegative(),
  columns: z.array(columnSchema.extend({ cards: z.array(cardSchema) })),
});

/** Строка журнала изменений: payload — ровно то событие, что получили клиенты в сокете */
export const boardChangeSchema = z.object({
  version: z.number().int().positive(),
  type: z.string(),
  entityId: z.uuid(),
  actorId: z.uuid(),
  createdAt: z.string(),
  payload: z.record(z.string(), z.unknown()),
});

export const boardChangesSchema = z.object({
  /** Текущая версия доски на момент ответа */
  currentVersion: z.number().int().nonnegative(),
  /** Строго по возрастанию версии, без пропусков, не больше CHANGES_PAGE_SIZE */
  changes: z.array(boardChangeSchema),
  /** Изменений больше, чем в ответе: повторить запрос с since = версии последнего */
  hasMore: z.boolean(),
});
