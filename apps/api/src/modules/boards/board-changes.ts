import type { z } from 'zod';
import type { Prisma } from '../../generated/prisma/client.js';
import {
  type BoardEvent,
  type BoardEventName,
  type BoardEventPayload,
  boardEventSchemas,
} from '../../realtime/events.js';

/** Общие поля каждого события: доска, версия после изменения, автор и вкладка автора */
export interface ChangeMeta {
  boardId: string;
  version: number;
  actorId: string;
  originClientId: string | null;
}

/** Данные конкретного события без общих полей */
export type ChangeData<E extends BoardEventName> = Omit<BoardEventPayload<E>, keyof ChangeMeta>;

/** К какой сущности относится событие: карточка, колонка, доска или участник */
export function entityIdOf(event: BoardEvent): string {
  switch (event.type) {
    case 'card:created':
    case 'card:updated':
    case 'card:moved':
      return event.payload.card.id;
    case 'card:deleted':
      return event.payload.cardId;
    case 'column:created':
    case 'column:updated':
      return event.payload.column.id;
    case 'column:deleted':
      return event.payload.columnId;
    case 'board:updated':
    case 'board:deleted':
      return event.payload.boardId;
    case 'members:changed':
      return event.payload.member.id;
  }
}

/**
 * Единственная точка записи изменения доски. Внутри транзакции записи (после bumpVersion,
 * с выданной им версией) собирает событие, проверяет его Zod-схемой контракта и пишет
 * строку в журнал BoardChange. Возвращает событие, которое после коммита уходит
 * в комнату доски: клиенты в сокете и дельта из журнала получают одно и то же.
 *
 * Схема отбрасывает лишние поля, поэтому в журнал не попадает ничего сверх контракта
 * событий. Невалидное событие — ошибка в коде: транзакция откатывается.
 *
 * Вызывать не напрямую из маршрутов, а через record в runBoardWrite: он проверяет,
 * что у каждой записи ровно одно изменение.
 */
export async function recordChange<E extends BoardEventName>(
  tx: Prisma.TransactionClient,
  meta: ChangeMeta,
  type: E,
  data: ChangeData<E>,
): Promise<BoardEvent> {
  const schema = boardEventSchemas[type] as unknown as z.ZodType<BoardEventPayload<E>>;
  const payload = schema.parse({ ...data, ...meta });
  const event = { type, payload } as BoardEvent;
  await tx.boardChange.create({
    data: {
      boardId: meta.boardId,
      version: meta.version,
      type,
      entityId: entityIdOf(event),
      actorId: meta.actorId,
      payload: payload as Prisma.InputJsonObject,
    },
  });
  return event;
}
