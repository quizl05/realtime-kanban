import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type App, buildApp } from '../src/app.js';
import { loadEnv } from '../src/config/env.js';
import type { BoardRole } from '../src/generated/prisma/client.js';

// Интеграционный тест: нужны Postgres и Redis из docker compose (pnpm docker:up)

const EMAIL_PREFIX = 'boards-spec-';
const uniqueIp = () => `10.${[0, 0, 0].map(() => Math.floor(Math.random() * 250) + 1).join('.')}`;

type Method = 'GET' | 'POST' | 'PATCH' | 'DELETE';

interface TestUser {
  id: string;
  token: string;
}

interface BoardDetail {
  role: BoardRole;
  columns: {
    id: string;
    title: string;
    position: string;
    cards: { id: string; title: string }[];
  }[];
}

describe('доски, колонки и карточки', () => {
  let app: App;
  const createdBoards: string[] = [];
  let owner: TestUser;
  let editor: TestUser;
  let viewer: TestUser;
  let stranger: TestUser;

  const api = (user: TestUser | null, method: Method, url: string, payload?: object) =>
    app.inject({
      method,
      url,
      headers: user ? { authorization: `Bearer ${user.token}` } : {},
      ...(payload ? { payload } : {}),
    });

  async function registerUser(): Promise<TestUser> {
    const res = await app.inject({
      method: 'POST',
      url: '/auth/register',
      remoteAddress: uniqueIp(),
      payload: {
        email: `${EMAIL_PREFIX}${randomUUID()}@example.com`,
        password: 'correct horse battery',
        name: 'Boards spec',
      },
    });
    const { accessToken, user } = res.json();
    return { id: user.id, token: accessToken };
  }

  async function createBoard(user: TestUser, title = 'Доска'): Promise<string> {
    const res = await api(user, 'POST', '/boards', { title });
    expect(res.statusCode).toBe(201);
    const { id } = res.json();
    createdBoards.push(id);
    return id;
  }

  async function createColumn(user: TestUser, boardId: string, title: string): Promise<string> {
    const res = await api(user, 'POST', `/boards/${boardId}/columns`, { title });
    expect(res.statusCode).toBe(201);
    return res.json().id;
  }

  async function createCard(
    user: TestUser,
    boardId: string,
    columnId: string,
    title: string,
  ): Promise<string> {
    const res = await api(user, 'POST', `/boards/${boardId}/columns/${columnId}/cards`, { title });
    expect(res.statusCode).toBe(201);
    return res.json().id;
  }

  const addMember = (boardId: string, user: TestUser, role: BoardRole) =>
    app.prisma.boardMember.create({ data: { boardId, userId: user.id, role } });

  async function getBoard(user: TestUser, boardId: string): Promise<BoardDetail> {
    const res = await api(user, 'GET', `/boards/${boardId}`);
    expect(res.statusCode).toBe(200);
    return res.json();
  }

  /** Порядок карточек по колонкам: { 'Колонка': ['a', 'b'] } */
  async function layout(boardId: string): Promise<Record<string, string[]>> {
    const board = await getBoard(owner, boardId);
    return Object.fromEntries(
      board.columns.map((c) => [c.title, c.cards.map((card) => card.title)]),
    );
  }

  beforeAll(async () => {
    app = buildApp({ env: loadEnv() });
    await app.ready();
    [owner, editor, viewer, stranger] = await Promise.all([
      registerUser(),
      registerUser(),
      registerUser(),
      registerUser(),
    ]);
  });

  afterAll(async () => {
    // Колонки, карточки и участники удаляются каскадом
    await app.prisma.board.deleteMany({ where: { id: { in: createdBoards } } });
    await app.prisma.user.deleteMany({ where: { email: { startsWith: EMAIL_PREFIX } } });
    await app.close();
  });

  describe('доски', () => {
    it('создатель доски становится участником с ролью owner', async () => {
      const res = await api(owner, 'POST', '/boards', { title: '  Новая доска  ' });
      expect(res.statusCode).toBe(201);
      const board = res.json();
      createdBoards.push(board.id);
      expect(board).toEqual({ id: expect.any(String), title: 'Новая доска', role: 'owner' });

      const member = await app.prisma.boardMember.findUnique({
        where: { boardId_userId: { boardId: board.id, userId: owner.id } },
      });
      expect(member?.role).toBe('owner');
    });

    it('список досок показывает только доски, где пользователь участник', async () => {
      const boardId = await createBoard(owner, 'Только для своих');
      await addMember(boardId, viewer, 'viewer');

      const ownerList = (await api(owner, 'GET', '/boards')).json();
      const viewerList = (await api(viewer, 'GET', '/boards')).json();
      const strangerList = (await api(stranger, 'GET', '/boards')).json();

      expect(ownerList).toContainEqual({ id: boardId, title: 'Только для своих', role: 'owner' });
      expect(viewerList).toContainEqual({ id: boardId, title: 'Только для своих', role: 'viewer' });
      expect(strangerList.map((b: { id: string }) => b.id)).not.toContain(boardId);
    });

    it('все маршруты требуют access-токен', async () => {
      const boardId = await createBoard(owner);
      for (const [method, url] of [
        ['GET', '/boards'],
        ['POST', '/boards'],
        ['GET', `/boards/${boardId}`],
        ['DELETE', `/boards/${boardId}`],
      ] as const) {
        expect((await api(null, method, url, { title: 'x' })).statusCode).toBe(401);
      }
    });

    it('валидирует params и body через Zod', async () => {
      const boardId = await createBoard(owner);
      expect((await api(owner, 'GET', '/boards/not-a-uuid')).statusCode).toBe(400);
      const empty = await api(owner, 'POST', `/boards/${boardId}/columns`, { title: '   ' });
      expect(empty.statusCode).toBe(400);
      expect(empty.json().details).toEqual([{ path: 'title', message: expect.any(String) }]);
    });
  });

  describe('права ролей', () => {
    let boardId: string;
    let columnId: string;
    let cardId: string;

    beforeAll(async () => {
      boardId = await createBoard(owner, 'Ролевая доска');
      await addMember(boardId, editor, 'editor');
      await addMember(boardId, viewer, 'viewer');
      columnId = await createColumn(owner, boardId, 'Бэклог');
      cardId = await createCard(owner, boardId, columnId, 'Карточка');
    });

    it('viewer читает доску и карточки, но ничего не меняет (403)', async () => {
      expect((await getBoard(viewer, boardId)).role).toBe('viewer');
      expect((await api(viewer, 'GET', `/boards/${boardId}/cards/${cardId}`)).statusCode).toBe(200);

      const writes: [Method, string, object?][] = [
        ['PATCH', `/boards/${boardId}`, { title: 'x' }],
        ['DELETE', `/boards/${boardId}`],
        ['POST', `/boards/${boardId}/columns`, { title: 'x' }],
        ['PATCH', `/boards/${boardId}/columns/${columnId}`, { title: 'x' }],
        ['DELETE', `/boards/${boardId}/columns/${columnId}`],
        ['POST', `/boards/${boardId}/columns/${columnId}/cards`, { title: 'x' }],
        ['PATCH', `/boards/${boardId}/cards/${cardId}`, { title: 'x' }],
        ['DELETE', `/boards/${boardId}/cards/${cardId}`],
        [
          'POST',
          `/boards/${boardId}/cards/${cardId}/move`,
          { columnId, afterCardId: null, beforeCardId: null },
        ],
      ];
      for (const [method, url, payload] of writes) {
        const res = await api(viewer, method, url, payload);
        expect(res.statusCode, `${method} ${url}`).toBe(403);
        expect(res.json().message).toBe('Insufficient board role');
      }
      expect(await layout(boardId)).toEqual({ Бэклог: ['Карточка'] });
    });

    it('editor создаёт, меняет и удаляет колонки и карточки, но не удаляет доску', async () => {
      const col = await createColumn(editor, boardId, 'Колонка editor');
      expect(
        (
          await api(editor, 'PATCH', `/boards/${boardId}/columns/${col}`, {
            title: 'Переименована',
          })
        ).json().title,
      ).toBe('Переименована');

      const card = await createCard(editor, boardId, col, 'Карточка editor');
      const patched = await api(editor, 'PATCH', `/boards/${boardId}/cards/${card}`, {
        title: 'Новое имя',
      });
      expect(patched.json()).toMatchObject({ id: card, title: 'Новое имя', columnId: col });

      const moved = await api(editor, 'POST', `/boards/${boardId}/cards/${card}/move`, {
        columnId,
        afterCardId: cardId,
        beforeCardId: null,
      });
      expect(moved.statusCode).toBe(200);
      expect((await api(editor, 'DELETE', `/boards/${boardId}/cards/${card}`)).statusCode).toBe(
        204,
      );
      expect((await api(editor, 'DELETE', `/boards/${boardId}/columns/${col}`)).statusCode).toBe(
        204,
      );
      expect(
        (await api(editor, 'PATCH', `/boards/${boardId}`, { title: 'Ролевая доска' })).statusCode,
      ).toBe(200);

      const deleteBoard = await api(editor, 'DELETE', `/boards/${boardId}`);
      expect(deleteBoard.statusCode).toBe(403);
    });

    it('owner удаляет доску вместе с колонками и карточками', async () => {
      const doomed = await createBoard(owner, 'На удаление');
      const col = await createColumn(owner, doomed, 'Колонка');
      await createCard(owner, doomed, col, 'Карточка');

      expect((await api(owner, 'DELETE', `/boards/${doomed}`)).statusCode).toBe(204);
      expect((await api(owner, 'GET', `/boards/${doomed}`)).statusCode).toBe(404);
      expect(await app.prisma.column.count({ where: { boardId: doomed } })).toBe(0);
      expect(await app.prisma.boardMember.count({ where: { boardId: doomed } })).toBe(0);
    });
  });

  describe('чужая доска', () => {
    it('не участник получает 404 на всё, как будто доски нет', async () => {
      const boardId = await createBoard(owner, 'Секретная доска');
      const columnId = await createColumn(owner, boardId, 'Колонка');
      const cardId = await createCard(owner, boardId, columnId, 'Карточка');

      const requests = (id: string): [Method, string, object?][] => [
        ['GET', `/boards/${id}`],
        ['PATCH', `/boards/${id}`, { title: 'x' }],
        ['DELETE', `/boards/${id}`],
        ['POST', `/boards/${id}/columns`, { title: 'x' }],
        ['PATCH', `/boards/${id}/columns/${columnId}`, { title: 'x' }],
        ['DELETE', `/boards/${id}/columns/${columnId}`],
        ['POST', `/boards/${id}/columns/${columnId}/cards`, { title: 'x' }],
        ['GET', `/boards/${id}/cards/${cardId}`],
        ['PATCH', `/boards/${id}/cards/${cardId}`, { title: 'x' }],
        ['DELETE', `/boards/${id}/cards/${cardId}`],
        [
          'POST',
          `/boards/${id}/cards/${cardId}/move`,
          { columnId, afterCardId: null, beforeCardId: null },
        ],
      ];

      const missingBoard = randomUUID();
      for (const [method, url, payload] of requests(boardId)) {
        const real = await api(stranger, method, url, payload);
        const missing = await api(stranger, method, url.replace(boardId, missingBoard), payload);
        expect(real.statusCode, `${method} ${url}`).toBe(404);
        // Ответ по существующей чужой доске неотличим от ответа по несуществующей
        expect(real.json().message).toBe('Board not found');
        expect(missing.statusCode).toBe(404);
        expect(missing.json().message).toBe(real.json().message);
      }
      expect(await layout(boardId)).toEqual({ Колонка: ['Карточка'] });
    });

    it('колонку и карточку другой доски нельзя достать через свою доску', async () => {
      const boardA = await createBoard(owner, 'A');
      const boardB = await createBoard(owner, 'B');
      const columnA = await createColumn(owner, boardA, 'A1');
      const cardA = await createCard(owner, boardA, columnA, 'card A');
      const columnB = await createColumn(owner, boardB, 'B1');
      const cardB = await createCard(owner, boardB, columnB, 'card B');

      const columnRequests: [Method, string, object?][] = [
        ['PATCH', `/boards/${boardA}/columns/${columnB}`, { title: 'x' }],
        ['DELETE', `/boards/${boardA}/columns/${columnB}`],
        ['POST', `/boards/${boardA}/columns/${columnB}/cards`, { title: 'x' }],
        // Карточку своей доски нельзя переместить в колонку чужой
        [
          'POST',
          `/boards/${boardA}/cards/${cardA}/move`,
          { columnId: columnB, afterCardId: null, beforeCardId: null },
        ],
      ];
      for (const [method, url, payload] of columnRequests) {
        const res = await api(owner, method, url, payload);
        expect(res.statusCode, `${method} ${url}`).toBe(404);
        expect(res.json().message).toBe('Column not found');
      }

      const cardRequests: [Method, string, object?][] = [
        ['GET', `/boards/${boardA}/cards/${cardB}`],
        ['PATCH', `/boards/${boardA}/cards/${cardB}`, { title: 'x' }],
        ['DELETE', `/boards/${boardA}/cards/${cardB}`],
        [
          'POST',
          `/boards/${boardA}/cards/${cardB}/move`,
          { columnId: columnA, afterCardId: null, beforeCardId: null },
        ],
      ];
      for (const [method, url, payload] of cardRequests) {
        const res = await api(owner, method, url, payload);
        expect(res.statusCode, `${method} ${url}`).toBe(404);
        expect(res.json().message).toBe('Card not found');
      }

      expect(await layout(boardA)).toEqual({ A1: ['card A'] });
      expect(await layout(boardB)).toEqual({ B1: ['card B'] });
    });

    it('участник своей доски не достаёт карточку чужой доски через свой boardId', async () => {
      const foreignBoard = await createBoard(owner, 'Чужая');
      const foreignColumn = await createColumn(owner, foreignBoard, 'Колонка');
      const foreignCard = await createCard(owner, foreignBoard, foreignColumn, 'Чужая карточка');
      const ownBoard = await createBoard(stranger, 'Своя');

      const res = await api(stranger, 'GET', `/boards/${ownBoard}/cards/${foreignCard}`);
      expect(res.statusCode).toBe(404);
      expect(res.json().message).toBe('Card not found');
    });
  });

  describe('порядок через fractional indexing', () => {
    it('новые колонки и карточки встают в конец, позиции растут побайтово', async () => {
      const boardId = await createBoard(owner);
      for (const title of ['Первая', 'Вторая', 'Третья']) await createColumn(owner, boardId, title);
      const board = await getBoard(owner, boardId);

      expect(board.columns.map((c) => c.title)).toEqual(['Первая', 'Вторая', 'Третья']);
      const positions = board.columns.map((c) => c.position);
      expect([...positions].sort()).toEqual(positions);
      expect(new Set(positions).size).toBe(3);

      const firstColumn = board.columns[0]?.id ?? '';
      for (const title of ['a', 'b', 'c']) await createCard(owner, boardId, firstColumn, title);
      expect((await layout(boardId)).Первая).toEqual(['a', 'b', 'c']);
    });
  });

  describe('перемещение карточки', () => {
    let boardId: string;
    const ids: Record<string, string> = {};
    const id = (name: string) => ids[name] ?? '';

    const move = (card: string, column: string, after: string | null, before: string | null) =>
      api(owner, 'POST', `/boards/${boardId}/cards/${id(card)}/move`, {
        columnId: id(column),
        afterCardId: after && id(after),
        beforeCardId: before && id(before),
      });

    beforeAll(async () => {
      boardId = await createBoard(owner, 'Перемещения');
      for (const column of ['L', 'R', 'E'])
        ids[column] = await createColumn(owner, boardId, column);
      for (const card of ['a', 'b', 'c'])
        ids[card] = await createCard(owner, boardId, id('L'), card);
      for (const card of ['d', 'e']) ids[card] = await createCard(owner, boardId, id('R'), card);
    });

    it('ставит карточку между соседями, в начало и в конец, в том числе в другую колонку', async () => {
      expect(await layout(boardId)).toEqual({ L: ['a', 'b', 'c'], R: ['d', 'e'], E: [] });

      const res = await move('a', 'R', 'd', 'e');
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ id: id('a'), columnId: id('R') });
      expect(await layout(boardId)).toEqual({ L: ['b', 'c'], R: ['d', 'a', 'e'], E: [] });

      expect((await move('c', 'R', null, 'd')).statusCode).toBe(200); // в начало
      expect((await move('e', 'L', 'b', null)).statusCode).toBe(200); // в конец
      expect(await layout(boardId)).toEqual({ L: ['b', 'e'], R: ['c', 'd', 'a'], E: [] });

      expect((await move('c', 'R', 'a', null)).statusCode).toBe(200); // внутри колонки
      expect((await move('d', 'E', null, null)).statusCode).toBe(200); // в пустую колонку
      expect(await layout(boardId)).toEqual({ L: ['b', 'e'], R: ['a', 'c'], E: ['d'] });
    });

    it('отвечает 409, если соседи не соседние, перепутаны или из другой колонки', async () => {
      const before = await layout(boardId);

      // Между «началом» и c лежит a
      expect((await move('b', 'R', null, 'c')).json()).toMatchObject({
        statusCode: 409,
        message: 'Neighbour cards are not adjacent, reload the board',
      });
      expect((await move('b', 'R', 'c', 'a')).json()).toMatchObject({
        statusCode: 409,
        message: 'Neighbour cards are in the wrong order',
      });
      expect((await move('b', 'R', 'e', null)).json()).toMatchObject({
        statusCode: 409,
        message: 'Neighbour card is not in the target column',
      });

      expect(await layout(boardId)).toEqual(before);
    });

    it('отвечает 400, если карточка указана своим же соседом или тело неполное', async () => {
      expect((await move('b', 'L', 'b', null)).statusCode).toBe(400);
      const partial = await api(owner, 'POST', `/boards/${boardId}/cards/${id('b')}/move`, {
        columnId: id('L'),
      });
      expect(partial.statusCode).toBe(400);
      expect(partial.json().details.map((d: { path: string }) => d.path)).toEqual([
        'afterCardId',
        'beforeCardId',
      ]);
    });
  });
});
