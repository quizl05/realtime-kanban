import { describe, expect, it } from 'vitest';
import type { ColumnWithCards } from '../../api/types';
import { applyCardMove, neighboursAt, planCardMove } from './move-card';

const card = (id: string, columnId: string) => ({ id, columnId, title: id, position: id });

/** Колонки: A = [a1, a2, a3], B = [b1], C пустая */
const columns: ColumnWithCards[] = [
  {
    id: 'A',
    boardId: 'board',
    title: 'A',
    position: 'a0',
    cards: [card('a1', 'A'), card('a2', 'A'), card('a3', 'A')],
  },
  { id: 'B', boardId: 'board', title: 'B', position: 'a1', cards: [card('b1', 'B')] },
  { id: 'C', boardId: 'board', title: 'C', position: 'a2', cards: [] },
];

const order = (cols: ColumnWithCards[]) =>
  Object.fromEntries(cols.map((c) => [c.id, c.cards.map((x) => x.id)]));

describe('соседи карточки', () => {
  it('neighboursAt: края колонки дают null', () => {
    expect(neighboursAt(['x', 'y', 'z'], 0)).toEqual({ afterCardId: null, beforeCardId: 'y' });
    expect(neighboursAt(['x', 'y', 'z'], 1)).toEqual({ afterCardId: 'x', beforeCardId: 'z' });
    expect(neighboursAt(['x', 'y', 'z'], 2)).toEqual({ afterCardId: 'y', beforeCardId: null });
    expect(neighboursAt(['x'], 0)).toEqual({ afterCardId: null, beforeCardId: null });
  });

  it('перенос в начало колонки', () => {
    expect(planCardMove(columns, 'a3', 'A', 0)).toEqual({
      cardId: 'a3',
      columnId: 'A',
      afterCardId: null,
      beforeCardId: 'a1',
    });
  });

  it('перенос в конец колонки', () => {
    expect(planCardMove(columns, 'a1', 'A', 2)).toEqual({
      cardId: 'a1',
      columnId: 'A',
      afterCardId: 'a3',
      beforeCardId: null,
    });
  });

  it('перенос в середину колонки', () => {
    expect(planCardMove(columns, 'a3', 'A', 1)).toEqual({
      cardId: 'a3',
      columnId: 'A',
      afterCardId: 'a1',
      beforeCardId: 'a2',
    });
  });

  it('перенос в пустую колонку: оба соседа null', () => {
    expect(planCardMove(columns, 'a2', 'C', 0)).toEqual({
      cardId: 'a2',
      columnId: 'C',
      afterCardId: null,
      beforeCardId: null,
    });
  });

  it('перенос между колонками считает соседей в целевой колонке', () => {
    expect(planCardMove(columns, 'a2', 'B', 0)).toEqual({
      cardId: 'a2',
      columnId: 'B',
      afterCardId: null,
      beforeCardId: 'b1',
    });
    expect(planCardMove(columns, 'b1', 'A', 3)).toEqual({
      cardId: 'b1',
      columnId: 'A',
      afterCardId: 'a3',
      beforeCardId: null,
    });
  });

  it('тот же порядок: запрос не нужен', () => {
    expect(planCardMove(columns, 'a2', 'A', 1)).toBeNull();
    expect(planCardMove(columns, 'b1', 'B', 0)).toBeNull();
  });

  it('неизвестная карточка или колонка: запроса нет', () => {
    expect(planCardMove(columns, 'nope', 'A', 0)).toBeNull();
    expect(planCardMove(columns, 'a1', 'nope', 0)).toBeNull();
  });
});

describe('применение переноса к кэшу', () => {
  it('раскладывает карточки так же, как получилось при перетаскивании', () => {
    const cases: [string, string, number][] = [
      ['a3', 'A', 0],
      ['a1', 'A', 2],
      ['a3', 'A', 1],
      ['a2', 'C', 0],
      ['a2', 'B', 0],
      ['b1', 'A', 3],
    ];
    for (const [cardId, columnId, index] of cases) {
      const plan = planCardMove(columns, cardId, columnId, index);
      expect(plan).not.toBeNull();
      if (!plan) continue;
      const moved = applyCardMove(columns, plan);
      const target = moved.find((c) => c.id === columnId);
      expect(target?.cards[index]?.id).toBe(cardId);
      expect(target?.cards[index]?.columnId).toBe(columnId);
    }
  });

  it('не меняет исходные колонки', () => {
    const before = order(columns);
    applyCardMove(columns, { cardId: 'a1', columnId: 'B', afterCardId: 'b1', beforeCardId: null });
    expect(order(columns)).toEqual(before);
  });

  it('если соседа уже нет, ставит рядом с оставшимся или в конец', () => {
    expect(
      order(
        applyCardMove(columns, {
          cardId: 'b1',
          columnId: 'A',
          afterCardId: 'gone',
          beforeCardId: 'a2',
        }),
      ).A,
    ).toEqual(['a1', 'b1', 'a2', 'a3']);
    expect(
      order(
        applyCardMove(columns, {
          cardId: 'b1',
          columnId: 'A',
          afterCardId: 'gone',
          beforeCardId: 'gone-too',
        }),
      ).A,
    ).toEqual(['a1', 'a2', 'a3', 'b1']);
  });
});
