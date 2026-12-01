import { z } from 'zod';

const title = z.string().trim().min(1).max(200);
const role = z.enum(['owner', 'editor', 'viewer']);

// — params —
export const boardParams = z.object({ boardId: z.uuid() });
export const columnParams = boardParams.extend({ columnId: z.uuid() });
export const cardParams = boardParams.extend({ cardId: z.uuid() });

// — body —
export const titleBody = z.object({ title });

export const moveCardBody = z.object({
  columnId: z.uuid(),
  /** Карточка, после которой встать; null — в начало колонки */
  afterCardId: z.uuid().nullable(),
  /** Карточка, перед которой встать; null — в конец колонки */
  beforeCardId: z.uuid().nullable(),
});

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
