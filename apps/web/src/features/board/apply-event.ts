import type { BoardDetail, Card, ColumnWithCards } from '../../api/types';
import type { BoardEvent } from '../../realtime/events';

/**
 * Как событие с версией eventVersion соотносится с доской в кэше:
 * apply — следующее по порядку, stale — уже учтено (дубликат или пришло после перезагрузки),
 * gap — какие-то события пропущены, доску надо перечитать с сервера.
 */
export function classifyVersion(
  cachedVersion: number,
  eventVersion: number,
): 'apply' | 'stale' | 'gap' {
  if (eventVersion <= cachedVersion) return 'stale';
  return eventVersion === cachedVersion + 1 ? 'apply' : 'gap';
}

// Ключи fractional indexing сравниваются как строки по кодам символов, как и на сервере
// (ORDER BY position). localeCompare здесь не подходит.
const byPosition = <T extends { position: string }>(a: T, b: T) =>
  a.position < b.position ? -1 : a.position > b.position ? 1 : 0;

/** Ставит карточку на место по её колонке и позиции, убрав прежнюю копию отовсюду */
function upsertCard(columns: ColumnWithCards[], card: Card): ColumnWithCards[] {
  return columns.map((column) => {
    const rest = column.cards.filter((c) => c.id !== card.id);
    if (column.id !== card.columnId) {
      return rest.length === column.cards.length ? column : { ...column, cards: rest };
    }
    return { ...column, cards: [...rest, card].sort(byPosition) };
  });
}

/**
 * Применяет чужое событие к доске из кэша. Не проверяет версию (это classifyVersion)
 * и не делает побочных эффектов (уход со страницы, перезапросы): только новые данные.
 */
export function applyBoardEvent(
  board: BoardDetail,
  event: BoardEvent,
  meId: string | null,
): BoardDetail {
  const next: BoardDetail = { ...board, version: event.payload.version };

  switch (event.type) {
    case 'card:created':
    case 'card:updated':
    case 'card:moved':
      return { ...next, columns: upsertCard(board.columns, event.payload.card) };

    case 'card:deleted': {
      const { cardId } = event.payload;
      return {
        ...next,
        columns: board.columns.map((column) =>
          column.cards.some((c) => c.id === cardId)
            ? { ...column, cards: column.cards.filter((c) => c.id !== cardId) }
            : column,
        ),
      };
    }

    case 'column:created':
    case 'column:updated': {
      const { column } = event.payload;
      const cards = board.columns.find((c) => c.id === column.id)?.cards ?? [];
      return {
        ...next,
        columns: [...board.columns.filter((c) => c.id !== column.id), { ...column, cards }].sort(
          byPosition,
        ),
      };
    }

    case 'column:deleted':
      return { ...next, columns: board.columns.filter((c) => c.id !== event.payload.columnId) };

    case 'board:updated':
      return { ...next, title: event.payload.board.title };

    case 'members:changed': {
      // Сменили роль мне: права в интерфейсе обновятся сразу, без перезагрузки
      const { change, member } = event.payload;
      return change === 'updated' && member.id === meId ? { ...next, role: member.role } : next;
    }

    case 'board:deleted':
      return next;
  }
}
