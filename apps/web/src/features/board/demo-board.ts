import type { Board, Card } from './types';

// Статичные данные экрана доски, пока нет API. Содержимое взято из прототипа в design/.

const card = (
  id: string,
  title: string,
  label: string,
  assigneeId: string,
  freshBy: string[] = [],
): Card => ({ id, title, label, assigneeId, freshBy });

export const demoBoard: Board = {
  id: 'realtime-kanban',
  title: 'realtime-kanban',
  workspace: 'Портфолио',
  version: 148,
  users: {
    me: { id: 'me', name: 'Вы', fullName: 'Вы', initials: 'ВЫ', color: '#3a4242' },
    anya: {
      id: 'anya',
      name: 'Аня',
      fullName: 'Аня Петрова',
      initials: 'АП',
      color: 'oklch(0.55 0.15 255)',
    },
    marat: {
      id: 'marat',
      name: 'Марат',
      fullName: 'Марат Галиев',
      initials: 'МГ',
      color: 'oklch(0.55 0.15 150)',
    },
    lena: {
      id: 'lena',
      name: 'Лена',
      fullName: 'Лена Ким',
      initials: 'ЛК',
      color: 'oklch(0.55 0.15 310)',
    },
  },
  presence: [
    { userId: 'me', activity: 'на доске' },
    { userId: 'anya', activity: 'на доске' },
    { userId: 'marat', activity: 'смотрит RK-7' },
    { userId: 'lena', activity: 'на доске' },
  ],
  columns: [
    {
      id: 'backlog',
      title: 'Бэклог',
      cards: [
        card('RK-9', 'Роли owner / editor / viewer', 'Бэкенд', 'marat'),
        card('RK-10', 'Audit log и undo/redo', 'Бэкенд', 'lena'),
        card('RK-11', 'e2e: два браузера редактируют одну доску', 'Тесты', 'me'),
      ],
    },
    {
      id: 'progress',
      title: 'В работе',
      cards: [
        card('RK-6', 'Описание карточки в TipTap поверх Yjs', 'Фронтенд', 'anya'),
        card('RK-7', 'Очередь синхронизации в IndexedDB', 'Фронтенд', 'me', ['marat']),
        card('RK-8', 'Дельта-синхронизация по версии доски', 'Бэкенд', 'marat'),
      ],
    },
    {
      id: 'review',
      title: 'Ревью',
      cards: [
        card('RK-4', 'Socket.io-комнаты на каждую доску', 'Бэкенд', 'lena'),
        card('RK-5', 'Индикатор присутствия на доске', 'Фронтенд', 'anya'),
      ],
    },
    {
      id: 'done',
      title: 'Готово',
      cards: [
        card('RK-1', 'Prisma-схема: User, Board, Column, Card', 'Бэкенд', 'marat'),
        card('RK-2', 'JWT access + refresh в httpOnly cookie', 'Бэкенд', 'lena'),
        card('RK-3', 'Drag-and-drop и fractional indexing', 'Фронтенд', 'me'),
      ],
    },
  ],
};
