import type { BoardDetail, BoardRole, BoardSummary } from '../api/types';

// Тестовые ответы API досок в формате boardDetailSchema / boardSummarySchema из apps/api

export const BOARD_ID = '11111111-1111-4111-8111-111111111111';
const TODO = '22222222-2222-4222-8222-222222222221';
const DOING = '22222222-2222-4222-8222-222222222222';

export const boardSummaries: BoardSummary[] = [
  { id: BOARD_ID, title: 'Портфолио', role: 'owner' },
  { id: '33333333-3333-4333-8333-333333333333', title: 'Дом', role: 'viewer' },
];

export function boardDetail(role: BoardRole = 'owner'): BoardDetail {
  return {
    id: BOARD_ID,
    title: 'Портфолио',
    role,
    version: 5,
    columns: [
      {
        id: TODO,
        boardId: BOARD_ID,
        title: 'Бэклог',
        position: 'a0',
        cards: [
          {
            id: '44444444-4444-4444-8444-444444444441',
            columnId: TODO,
            title: 'Авторизация',
            position: 'a0',
          },
          {
            id: '44444444-4444-4444-8444-444444444442',
            columnId: TODO,
            title: 'CRUD досок',
            position: 'a1',
          },
        ],
      },
      { id: DOING, boardId: BOARD_ID, title: 'В работе', position: 'a1', cards: [] },
    ],
  };
}

/** Пустая дельта: с версии since ничего не менялось */
export const noChanges = (version = 5) => ({
  currentVersion: version,
  changes: [],
  hasMore: false,
});

export const ids = {
  board: BOARD_ID,
  todo: TODO,
  doing: DOING,
  auth: '44444444-4444-4444-8444-444444444441',
  crud: '44444444-4444-4444-8444-444444444442',
};
