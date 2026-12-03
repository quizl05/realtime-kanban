import type { ApiClient } from '../../api/client';
import type { BoardDetail, Card, Column, ColumnWithCards } from '../../api/types';
import type { BoardEvent } from '../../realtime/events';
import { applyBoardEvent } from './apply-event';
import { applyCardMove } from './move-card';

/**
 * Операции офлайн-очереди: все записи колонок и карточек. Каждая — один REST-запрос
 * с X-Op-Id = opId. Создаваемые колонки и карточки получают id на клиенте, поэтому
 * следующие операции (перенос, переименование) могут ссылаться на них до отправки.
 */
export interface OpParams {
  'column:create': { columnId: string; title: string };
  'column:rename': { columnId: string; title: string };
  'column:delete': { columnId: string };
  'card:create': { cardId: string; columnId: string; title: string };
  'card:rename': { cardId: string; title: string };
  'card:delete': { cardId: string };
  'card:move': {
    cardId: string;
    columnId: string;
    afterCardId: string | null;
    beforeCardId: string | null;
  };
}

export type OpType = keyof OpParams;

export type QueuedOp = {
  [T in OpType]: {
    /** UUID операции, он же X-Op-Id: повтор не применится на сервере второй раз */
    opId: string;
    type: T;
    boardId: string;
    params: OpParams[T];
    /** Время постановки в очередь, мс */
    createdAt: number;
    /** Название карточки или колонки на момент операции: для уведомлений об отказе */
    subject: string;
  };
}[OpType];

/** Операция без служебных полей: так её ставят в очередь */
export type NewOp = {
  [T in OpType]: { type: T; params: OpParams[T]; subject: string };
}[OpType];

const isCardOp = (op: QueuedOp) => op.type.startsWith('card:');

/** Карточка, к которой относится операция (null для операций колонок) */
export function cardIdOf(op: QueuedOp): string | null {
  return 'cardId' in op.params ? op.params.cardId : null;
}

/** Колонка операции: сама колонка или колонка, куда создают и переносят карточку */
export function columnIdOf(op: QueuedOp): string | null {
  return 'columnId' in op.params ? op.params.columnId : null;
}

function updateCards(
  columns: ColumnWithCards[],
  cardId: string,
  update: (card: Card) => Card | null,
): ColumnWithCards[] {
  return columns.map((column) => {
    if (!column.cards.some((card) => card.id === cardId)) return column;
    return {
      ...column,
      cards: column.cards.flatMap((card) => {
        if (card.id !== cardId) return [card];
        const next = update(card);
        return next ? [next] : [];
      }),
    };
  });
}

const hasCard = (columns: ColumnWithCards[], cardId: string) =>
  columns.some((column) => column.cards.some((card) => card.id === cardId));

/** Применяет одну операцию к колонкам. Идемпотентно: уже применённая ничего не меняет */
function applyOp(columns: ColumnWithCards[], op: QueuedOp): ColumnWithCards[] {
  switch (op.type) {
    case 'column:create': {
      const { columnId, title } = op.params;
      if (columns.some((column) => column.id === columnId)) return columns;
      // Позицию выдаст сервер; до ответа колонка просто стоит последней
      return [...columns, { id: columnId, boardId: op.boardId, title, position: '', cards: [] }];
    }
    case 'column:rename': {
      const { columnId, title } = op.params;
      return columns.map((column) => (column.id === columnId ? { ...column, title } : column));
    }
    case 'column:delete':
      return columns.filter((column) => column.id !== op.params.columnId);
    case 'card:create': {
      const { cardId, columnId, title } = op.params;
      if (hasCard(columns, cardId)) return columns;
      return columns.map((column) =>
        column.id === columnId
          ? { ...column, cards: [...column.cards, { id: cardId, columnId, title, position: '' }] }
          : column,
      );
    }
    case 'card:rename':
      return updateCards(columns, op.params.cardId, (card) => ({
        ...card,
        title: op.params.title,
      }));
    case 'card:delete':
      return updateCards(columns, op.params.cardId, () => null);
    case 'card:move':
      return hasCard(columns, op.params.cardId) ? applyCardMove(columns, op.params) : columns;
  }
}

/**
 * Что видит пользователь: серверный снимок доски (кэш TanStack Query) плюс неотправленные
 * операции этой доски по порядку. Снимок и версия не меняются: оптимистичные правки живут
 * только здесь и исчезают сами, когда операцию отправят или отклонят.
 */
export function applyOps(board: BoardDetail, ops: readonly QueuedOp[]): BoardDetail {
  const own = ops.filter((op) => op.boardId === board.id);
  if (own.length === 0) return board;
  return { ...board, columns: own.reduce(applyOp, board.columns) };
}

/** Карточки с неотправленным созданием или изменением (значок на карточке) */
export function pendingCardIds(ops: readonly QueuedOp[]): ReadonlySet<string> {
  const ids = new Set<string>();
  for (const op of ops) {
    const cardId = cardIdOf(op);
    if (cardId && op.type !== 'card:delete') ids.add(cardId);
  }
  return ids;
}

const seg = encodeURIComponent;

interface OpRequest {
  method: 'POST' | 'PATCH' | 'DELETE';
  path: string;
  body?: unknown;
}

/** REST-запрос операции (маршруты apps/api/src/modules/boards/boards.routes.ts) */
export function opRequest(op: QueuedOp): OpRequest {
  const board = `/boards/${seg(op.boardId)}`;
  switch (op.type) {
    case 'column:create':
      return {
        method: 'POST',
        path: `${board}/columns`,
        body: { id: op.params.columnId, title: op.params.title },
      };
    case 'column:rename':
      return {
        method: 'PATCH',
        path: `${board}/columns/${seg(op.params.columnId)}`,
        body: { title: op.params.title },
      };
    case 'column:delete':
      return { method: 'DELETE', path: `${board}/columns/${seg(op.params.columnId)}` };
    case 'card:create':
      return {
        method: 'POST',
        path: `${board}/columns/${seg(op.params.columnId)}/cards`,
        body: { id: op.params.cardId, title: op.params.title },
      };
    case 'card:rename':
      return {
        method: 'PATCH',
        path: `${board}/cards/${seg(op.params.cardId)}`,
        body: { title: op.params.title },
      };
    case 'card:delete':
      return { method: 'DELETE', path: `${board}/cards/${seg(op.params.cardId)}` };
    case 'card:move': {
      const { cardId, columnId, afterCardId, beforeCardId } = op.params;
      return {
        method: 'POST',
        path: `${board}/cards/${seg(cardId)}/move`,
        body: { columnId, afterCardId, beforeCardId },
      };
    }
  }
}

/** Отправляет операцию с X-Op-Id; ответ — колонка, карточка или null (204) */
export function sendOp(client: ApiClient, op: QueuedOp): Promise<unknown> {
  const { method, path, body } = opRequest(op);
  return client.request<unknown>(path, {
    method,
    ...(body === undefined ? {} : { body }),
    headers: { 'x-op-id': op.opId },
  });
}

/**
 * Ответ сервера на операцию — в серверный снимок. Версию не трогаем: REST-ответ её не
 * сообщает. Само изменение придёт ещё раз (событием или из дельты) со своей версией
 * и применится идемпотентно, поэтому снимок сходится с сервером.
 */
export function applyOpResult(board: BoardDetail, op: QueuedOp, body: unknown): BoardDetail {
  const meta = {
    boardId: board.id,
    version: board.version,
    actorId: '',
    originClientId: null,
  };
  let event: BoardEvent;
  switch (op.type) {
    case 'column:create':
    case 'column:rename':
      event = { type: 'column:updated', payload: { ...meta, column: body as Column } };
      break;
    case 'column:delete':
      event = { type: 'column:deleted', payload: { ...meta, columnId: op.params.columnId } };
      break;
    case 'card:create':
    case 'card:rename':
    case 'card:move':
      event = { type: 'card:updated', payload: { ...meta, card: body as Card } };
      break;
    case 'card:delete':
      event = { type: 'card:deleted', payload: { ...meta, cardId: op.params.cardId } };
      break;
  }
  return applyBoardEvent(board, event, null);
}

// ——— отказы сервера ———

export const LOST_EDIT_ACCESS =
  'У вас больше нет прав на редактирование, несинхронизированные изменения не сохранены';
export const MOVE_CONFLICT = 'Карточку не удалось переместить, состав колонки изменился';
export const GENERIC_REJECTION =
  'Одно из изменений сервер отклонил, оно не сохранено. Доска сверена с сервером.';

export interface Rejection {
  /** opId операций, которые убрать из очереди (отклонённая и зависимые) */
  drop: string[];
  notice: string;
  /** reload — перечитать доску целиком; catch-up — догнать по дельте после очереди */
  resync: 'reload' | 'catch-up';
}

function notFoundNotice(op: QueuedOp, code: string): string {
  const name = `«${op.subject}»`;
  if (code === 'ID_CONFLICT') {
    return isCardOp(op)
      ? `Карточку ${name} не удалось создать: такой идентификатор уже занят.`
      : `Колонку ${name} не удалось создать: такой идентификатор уже занят.`;
  }
  if (code === 'CARD_NOT_FOUND') {
    return `Изменения карточки ${name} не сохранены: карточку уже удалили.`;
  }
  // COLUMN_NOT_FOUND
  switch (op.type) {
    case 'card:create':
      return `Карточку ${name} не удалось создать: колонку уже удалили.`;
    case 'card:move':
      return `Карточку ${name} не удалось переместить: колонку уже удалили.`;
    default:
      return `Изменения колонки ${name} не сохранены: колонку уже удалили.`;
  }
}

/**
 * Что делать с очередью, когда сервер отклонил операцию failed (голову очереди).
 *
 * CARD_NOT_FOUND, COLUMN_NOT_FOUND, ID_CONFLICT: сущность мертва — убираем операцию и все
 * следующие, которые на неё ссылаются (перенос и переименование карточки, создание которой
 * отвергнуто; карточки, создаваемые в удалённой колонке, и всё с ними).
 * INSUFFICIENT_ROLE: прав нет — убираем все операции доски.
 * POSITION_CONFLICT и прочие 4xx: убираем только эту операцию.
 */
export function planRejection(
  ops: readonly QueuedOp[],
  failed: QueuedOp,
  code: string | null,
): Rejection {
  const sameBoard = ops.filter((op) => op.boardId === failed.boardId);

  if (code === 'INSUFFICIENT_ROLE') {
    return { drop: sameBoard.map((op) => op.opId), notice: LOST_EDIT_ACCESS, resync: 'reload' };
  }
  if (code === 'POSITION_CONFLICT') {
    return {
      drop: [failed.opId],
      notice: failed.type === 'card:move' ? MOVE_CONFLICT : GENERIC_REJECTION,
      resync: 'catch-up',
    };
  }
  if (code !== 'CARD_NOT_FOUND' && code !== 'COLUMN_NOT_FOUND' && code !== 'ID_CONFLICT') {
    return { drop: [failed.opId], notice: GENERIC_REJECTION, resync: 'catch-up' };
  }

  const deadCards = new Set<string>();
  const deadColumns = new Set<string>();
  const failedCard = cardIdOf(failed);
  const failedColumn = columnIdOf(failed);
  if (code === 'CARD_NOT_FOUND' && failedCard) deadCards.add(failedCard);
  if (code === 'COLUMN_NOT_FOUND' && failedColumn) {
    deadColumns.add(failedColumn);
    // Карточку некуда создать: она тоже не появится
    if (failed.type === 'card:create') deadCards.add(failed.params.cardId);
  }
  if (code === 'ID_CONFLICT') {
    if (failed.type === 'card:create') deadCards.add(failed.params.cardId);
    if (failed.type === 'column:create') deadColumns.add(failed.params.columnId);
  }

  const drop = [failed.opId];
  for (const op of sameBoard) {
    if (op.opId === failed.opId) continue;
    const cardId = cardIdOf(op);
    const columnId = columnIdOf(op);
    const dependsOnCard = cardId !== null && deadCards.has(cardId);
    const intoDeadColumn = columnId !== null && deadColumns.has(columnId);
    if (!dependsOnCard && !intoDeadColumn) continue;
    drop.push(op.opId);
    if (op.type === 'card:create') deadCards.add(op.params.cardId);
  }
  return { drop, notice: notFoundNotice(failed, code), resync: 'catch-up' };
}
