import type { ColumnWithCards } from '../../api/types';

/** Тело POST /boards/:boardId/cards/:cardId/move (moveCardBody в apps/api) */
export interface CardMove {
  cardId: string;
  columnId: string;
  /** Карточка сверху в целевой колонке; null — карточка встаёт в начало */
  afterCardId: string | null;
  /** Карточка снизу в целевой колонке; null — карточка встаёт в конец */
  beforeCardId: string | null;
}

/** Соседи элемента с индексом index в итоговом порядке колонки; null означает край */
export function neighboursAt(
  orderedIds: readonly string[],
  index: number,
): Pick<CardMove, 'afterCardId' | 'beforeCardId'> {
  return {
    afterCardId: orderedIds[index - 1] ?? null,
    beforeCardId: orderedIds[index + 1] ?? null,
  };
}

/** Колонка с карточкой или сама колонка, если id принадлежит колонке */
export function findColumnId(columns: readonly ColumnWithCards[], id: string): string | null {
  for (const column of columns) {
    if (column.id === id || column.cards.some((card) => card.id === id)) return column.id;
  }
  return null;
}

/**
 * Перекладывает карточку в колонку toColumnId на позицию toIndex
 * (индекс в итоговом порядке колонки). Возвращает новые массивы, исходные не меняет.
 */
export function relocateCard(
  columns: readonly ColumnWithCards[],
  cardId: string,
  toColumnId: string,
  toIndex: number,
): ColumnWithCards[] {
  const card = columns.flatMap((column) => column.cards).find((c) => c.id === cardId);
  if (!card || !columns.some((column) => column.id === toColumnId)) return [...columns];

  return columns.map((column) => {
    const rest = column.cards.filter((c) => c.id !== cardId);
    if (column.id !== toColumnId) {
      return rest.length === column.cards.length ? column : { ...column, cards: rest };
    }
    const index = Math.max(0, Math.min(toIndex, rest.length));
    return {
      ...column,
      cards: [...rest.slice(0, index), { ...card, columnId: toColumnId }, ...rest.slice(index)],
    };
  });
}

/**
 * Запрос на перенос по итоговому месту карточки: колонка и индекс в ней.
 * null, если карточка осталась там же, где была, и запрос не нужен.
 */
export function planCardMove(
  columns: readonly ColumnWithCards[],
  cardId: string,
  toColumnId: string,
  toIndex: number,
): CardMove | null {
  const fromColumnId = findColumnId(columns, cardId);
  const target = columns.find((column) => column.id === toColumnId);
  if (!fromColumnId || !target) return null;

  const fromIndex = columns
    .find((column) => column.id === fromColumnId)
    ?.cards.findIndex((card) => card.id === cardId);
  if (fromColumnId === toColumnId && fromIndex === toIndex) return null;

  const moved = relocateCard(columns, cardId, toColumnId, toIndex);
  const orderedIds = (moved.find((column) => column.id === toColumnId)?.cards ?? []).map(
    (card) => card.id,
  );
  return { cardId, columnId: toColumnId, ...neighboursAt(orderedIds, orderedIds.indexOf(cardId)) };
}

/**
 * Применяет перенос к колонкам так же, как сервер: после afterCardId,
 * иначе перед beforeCardId, иначе в начало (after = null) колонки.
 * Если соседа уже нет на месте, карточка встаёт рядом с оставшимся соседом или в конец.
 */
export function applyCardMove(
  columns: readonly ColumnWithCards[],
  move: CardMove,
): ColumnWithCards[] {
  const target = columns.find((column) => column.id === move.columnId);
  if (!target) return [...columns];
  const ids = target.cards.map((card) => card.id).filter((id) => id !== move.cardId);

  let index: number;
  if (move.afterCardId === null) index = 0;
  else if (ids.includes(move.afterCardId)) index = ids.indexOf(move.afterCardId) + 1;
  else if (move.beforeCardId !== null && ids.includes(move.beforeCardId))
    index = ids.indexOf(move.beforeCardId);
  else index = ids.length;

  return relocateCard(columns, move.cardId, move.columnId, index);
}
