import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { io as connect, type Socket } from 'socket.io-client';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { type App, buildApp } from '../src/app.js';
import { loadEnv } from '../src/config/env.js';
import type { BoardRole } from '../src/generated/prisma/client.js';
import { CHANGES_PAGE_SIZE } from '../src/modules/boards/boards.routes.js';
import { type BoardEventName, boardEventSchemas, type JoinAck } from '../src/realtime/events.js';

// Интеграционный тест журнала изменений, дельты и X-Op-Id: настоящий HTTP-сервер
// (для Socket.io), app.inject() для запросов, Postgres и Redis из docker compose

const EMAIL_PREFIX = 'sync-spec-';
const uniqueIp = () => `10.${[0, 0, 0].map(() => Math.floor(Math.random() * 250) + 1).join('.')}`;

type Method = 'GET' | 'POST' | 'PATCH' | 'DELETE';

interface TestUser {
  id: string;
  name: string;
  email: string;
  token: string;
}

interface Change {
  version: number;
  type: string;
  entityId: string;
  actorId: string;
  createdAt: string;
  payload: Record<string, unknown>;
}

interface ChangesResponse {
  currentVersion: number;
  changes: Change[];
  hasMore: boolean;
}

interface Card {
  id: string;
  columnId: string;
  title: string;
  position: string;
}

describe('журнал изменений, дельта и идемпотентность', () => {
  let app: App;
  let url: string;
  const sockets: Socket[] = [];
  const createdBoards: string[] = [];
  let owner: TestUser;
  let editor: TestUser;
  let viewer: TestUser;
  let stranger: TestUser;

  interface Options {
    opId?: string;
    clientId?: string;
  }

  const api = (
    user: TestUser,
    method: Method,
    path: string,
    payload?: object,
    { opId, clientId }: Options = {},
  ) =>
    app.inject({
      method,
      url: path,
      headers: {
        authorization: `Bearer ${user.token}`,
        ...(opId ? { 'x-op-id': opId } : {}),
        ...(clientId ? { 'x-client-id': clientId } : {}),
      },
      ...(payload ? { payload } : {}),
    });

  async function registerUser(name: string): Promise<TestUser> {
    const email = `${EMAIL_PREFIX}${randomUUID()}@example.com`;
    const res = await app.inject({
      method: 'POST',
      url: '/auth/register',
      remoteAddress: uniqueIp(),
      payload: { email, password: 'correct horse battery', name },
    });
    const { accessToken, user } = res.json();
    return { id: user.id, name, email, token: accessToken };
  }

  async function createBoard(members: [TestUser, BoardRole][] = []): Promise<string> {
    const res = await api(owner, 'POST', '/boards', { title: 'Sync' });
    expect(res.statusCode).toBe(201);
    const boardId: string = res.json().id;
    createdBoards.push(boardId);
    if (members.length > 0) {
      await app.prisma.boardMember.createMany({
        data: members.map(([user, role]) => ({ boardId, userId: user.id, role })),
      });
    }
    return boardId;
  }

  async function createColumn(boardId: string, title = 'Колонка', user = owner): Promise<string> {
    const res = await api(user, 'POST', `/boards/${boardId}/columns`, { title });
    expect(res.statusCode).toBe(201);
    return res.json().id;
  }

  async function createCard(boardId: string, columnId: string, title = 'Карточка'): Promise<Card> {
    const res = await api(owner, 'POST', `/boards/${boardId}/columns/${columnId}/cards`, { title });
    expect(res.statusCode).toBe(201);
    return res.json();
  }

  const versionOf = async (boardId: string) =>
    (await app.prisma.board.findUniqueOrThrow({ where: { id: boardId } })).version;

  const journal = (boardId: string) =>
    app.prisma.boardChange.findMany({ where: { boardId }, orderBy: { version: 'asc' } });

  const cardsIn = (columnId: string) => app.prisma.card.findMany({ where: { columnId } });

  const changes = (user: TestUser, boardId: string, since: number | string) =>
    api(user, 'GET', `/boards/${boardId}/changes?since=${since}`);

  async function joined(user: TestUser, boardId: string) {
    const socket = connect(url, {
      auth: { token: user.token },
      transports: ['websocket'],
      reconnection: false,
      forceNew: true,
    });
    sockets.push(socket);
    await new Promise<void>((resolve, reject) => {
      socket.once('connect', () => resolve());
      socket.once('connect_error', reject);
    });
    const ack = (await socket.emitWithAck('board:join', { boardId })) as JoinAck;
    expect(ack.ok).toBe(true);
    const events: { event: string; payload: Record<string, unknown> }[] = [];
    socket.onAny((event: string, payload: Record<string, unknown>) => {
      if (event !== 'presence:update') events.push({ event, payload });
    });
    return events;
  }

  /** Даём серверу время разослать то, что он мог бы разослать */
  const settle = () => new Promise((resolve) => setTimeout(resolve, 150));

  beforeAll(async () => {
    app = buildApp({ env: loadEnv() });
    await app.listen({ port: 0, host: '127.0.0.1' });
    url = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
    owner = await registerUser('Оля');
    editor = await registerUser('Эдик');
    viewer = await registerUser('Вика');
    stranger = await registerUser('Чужой');
  });

  afterEach(() => {
    for (const socket of sockets.splice(0)) socket.disconnect();
  });

  afterAll(async () => {
    await app.prisma.board.deleteMany({ where: { id: { in: createdBoards } } });
    await app.prisma.user.deleteMany({ where: { email: { startsWith: EMAIL_PREFIX } } });
    await app.close();
  });

  // ——— Журнал ———

  describe('журнал BoardChange', () => {
    it('каждая запись — одна строка с той же версией, подряд и без пропусков', async () => {
      const boardId = await createBoard();
      const columnId = await createColumn(boardId, 'Бэклог');
      const card = await createCard(boardId, columnId);
      await api(owner, 'PATCH', `/boards/${boardId}/cards/${card.id}`, { title: 'Новое' });
      await api(owner, 'POST', `/boards/${boardId}/cards/${card.id}/move`, {
        columnId,
        afterCardId: null,
        beforeCardId: null,
      });
      await api(owner, 'PATCH', `/boards/${boardId}`, { title: 'Переименована' });
      await api(owner, 'POST', `/boards/${boardId}/members`, {
        email: editor.email,
        role: 'editor',
      });
      await api(owner, 'PATCH', `/boards/${boardId}/members/${editor.id}`, { role: 'viewer' });
      await api(owner, 'DELETE', `/boards/${boardId}/cards/${card.id}`);
      await api(owner, 'DELETE', `/boards/${boardId}/members/${editor.id}`);
      await api(owner, 'DELETE', `/boards/${boardId}/columns/${columnId}`);

      const rows = await journal(boardId);
      expect(rows.map((row) => [row.version, row.type, row.entityId])).toEqual([
        [1, 'column:created', columnId],
        [2, 'card:created', card.id],
        [3, 'card:updated', card.id],
        [4, 'card:moved', card.id],
        [5, 'board:updated', boardId],
        [6, 'members:changed', editor.id],
        [7, 'members:changed', editor.id],
        [8, 'card:deleted', card.id],
        [9, 'members:changed', editor.id],
        [10, 'column:deleted', columnId],
      ]);
      expect(await versionOf(boardId)).toBe(10);
      expect(rows.every((row) => row.actorId === owner.id && row.payload !== null)).toBe(true);
    });

    it('параллельные записи тоже идут подряд: версии 1..N, ни одной пропущенной или повторной', async () => {
      const boardId = await createBoard();
      const columnId = await createColumn(boardId);
      const card = await createCard(boardId, columnId);

      const results = await Promise.all([
        ...Array.from({ length: 12 }, (_, i) =>
          api(owner, 'POST', `/boards/${boardId}/columns/${columnId}/cards`, { title: `p${i}` }),
        ),
        ...Array.from({ length: 6 }, (_, i) =>
          api(owner, 'PATCH', `/boards/${boardId}/cards/${card.id}`, { title: `t${i}` }),
        ),
        ...Array.from({ length: 4 }, (_, i) =>
          api(owner, 'POST', `/boards/${boardId}/columns`, { title: `c${i}` }),
        ),
      ]);
      expect(results.every((res) => res.statusCode < 300)).toBe(true);

      const rows = await journal(boardId);
      const total = 2 + 12 + 6 + 4;
      expect(rows.map((row) => row.version)).toEqual(
        Array.from({ length: total }, (_, i) => i + 1),
      );
      expect(await versionOf(boardId)).toBe(total);
      // Версия в теле события совпадает с версией строки
      expect(
        rows.every((row) => (row.payload as { version: number }).version === row.version),
      ).toBe(true);
    });

    it('событие в сокете — ровно строка журнала (и ровно то, что отдаёт дельта)', async () => {
      const boardId = await createBoard([[editor, 'editor']]);
      const columnId = await createColumn(boardId);
      const events = await joined(editor, boardId);

      const card = await api(
        owner,
        'POST',
        `/boards/${boardId}/columns/${columnId}/cards`,
        { title: 'Из сокета' },
        { clientId: 'tab-1' },
      );
      await api(owner, 'POST', `/boards/${boardId}/members`, {
        email: viewer.email,
        role: 'viewer',
      });
      await settle();

      const rows = (await journal(boardId)).slice(1);
      expect(events).toHaveLength(2);
      expect(events.map((e) => e.event)).toEqual(rows.map((row) => row.type));
      expect(events.map((e) => e.payload)).toEqual(rows.map((row) => row.payload));
      expect(events[0]?.payload).toEqual({
        boardId,
        version: 2,
        actorId: owner.id,
        originClientId: 'tab-1',
        card: card.json(),
      });

      const delta: ChangesResponse = (await changes(editor, boardId, 1)).json();
      expect(delta.changes.map((c) => c.payload)).toEqual(events.map((e) => e.payload));
    });
  });

  // ——— Дельта ———

  describe('GET /boards/:boardId/changes', () => {
    it('отдаёт изменения после since по возрастанию; since = текущей версии — пустая дельта', async () => {
      const boardId = await createBoard([[viewer, 'viewer']]);
      const columnId = await createColumn(boardId);
      const card = await createCard(boardId, columnId);
      await api(owner, 'PATCH', `/boards/${boardId}/cards/${card.id}`, { title: 'Правка' });

      const all = await changes(viewer, boardId, 0);
      expect(all.statusCode).toBe(200);
      const body: ChangesResponse = all.json();
      expect(body.currentVersion).toBe(3);
      expect(body.hasMore).toBe(false);
      expect(body.changes.map((c) => [c.version, c.type])).toEqual([
        [1, 'column:created'],
        [2, 'card:created'],
        [3, 'card:updated'],
      ]);
      expect(body.changes[2]).toEqual({
        version: 3,
        type: 'card:updated',
        entityId: card.id,
        actorId: owner.id,
        createdAt: expect.any(String),
        payload: {
          boardId,
          version: 3,
          actorId: owner.id,
          originClientId: null,
          card: { ...card, title: 'Правка' },
        },
      });

      const tail: ChangesResponse = (await changes(viewer, boardId, 2)).json();
      expect(tail.changes.map((c) => c.version)).toEqual([3]);

      expect((await changes(viewer, boardId, 3)).json()).toEqual({
        currentVersion: 3,
        changes: [],
        hasMore: false,
      });
    });

    it(`больше ${CHANGES_PAGE_SIZE} изменений — страницами с hasMore`, async () => {
      const boardId = await createBoard();
      const total = CHANGES_PAGE_SIZE * 2 + 37;
      // Журнал длинной истории кладём напрямую: так быстрее, чем тысяча запросов
      await app.prisma.boardChange.createMany({
        data: Array.from({ length: total }, (_, i) => ({
          boardId,
          version: i + 1,
          type: 'board:updated',
          entityId: boardId,
          actorId: owner.id,
          payload: { boardId, version: i + 1, actorId: owner.id, originClientId: null },
        })),
      });
      await app.prisma.board.update({ where: { id: boardId }, data: { version: total } });

      const versions: number[] = [];
      let since = 0;
      let pages = 0;
      for (;;) {
        const page: ChangesResponse = (await changes(owner, boardId, since)).json();
        pages += 1;
        expect(page.changes.length).toBeLessThanOrEqual(CHANGES_PAGE_SIZE);
        versions.push(...page.changes.map((c) => c.version));
        if (!page.hasMore) break;
        since = page.changes.at(-1)?.version ?? since;
      }
      expect(pages).toBe(3);
      expect(versions).toEqual(Array.from({ length: total }, (_, i) => i + 1));
    });

    it('410 RESYNC_REQUIRED: since из будущего', async () => {
      const boardId = await createBoard();
      await createColumn(boardId);

      const res = await changes(owner, boardId, 2);
      expect(res.statusCode).toBe(410);
      expect(res.json()).toMatchObject({ statusCode: 410, code: 'RESYNC_REQUIRED' });
    });

    it('410 RESYNC_REQUIRED: начало журнала уже вычищено или доска старше журнала', async () => {
      const boardId = await createBoard();
      const columnId = await createColumn(boardId);
      await createCard(boardId, columnId, 'a');
      await createCard(boardId, columnId, 'b');
      // Чистка удалила версии 1 и 2: непрерывная цепочка начинается после версии 2
      await app.prisma.boardChange.deleteMany({ where: { boardId, version: { lte: 2 } } });

      for (const since of [0, 1]) {
        const res = await changes(owner, boardId, since);
        expect(res.statusCode).toBe(410);
        expect(res.json().code).toBe('RESYNC_REQUIRED');
      }
      expect((await changes(owner, boardId, 2)).json().changes).toHaveLength(1);

      // Доска с версией, у которой журнала нет вовсе (изменена до появления журнала)
      const legacy = await createBoard();
      await app.prisma.board.update({ where: { id: legacy }, data: { version: 7 } });
      expect((await changes(owner, legacy, 3)).statusCode).toBe(410);
      expect((await changes(owner, legacy, 7)).statusCode).toBe(200);
    });

    it('since проверяется: не число или отрицательное — 400', async () => {
      const boardId = await createBoard();
      for (const since of ['-1', 'abc', '1.5']) {
        const res = await changes(owner, boardId, since);
        expect(res.statusCode).toBe(400);
        expect(res.json().code).toBe('VALIDATION_FAILED');
      }
      expect((await api(owner, 'GET', `/boards/${boardId}/changes`)).statusCode).toBe(400);
    });

    it('не участник и несуществующая доска — одинаковый 404; удалённый участник — тоже', async () => {
      const boardId = await createBoard([[editor, 'editor']]);
      await createColumn(boardId);

      const foreign = await changes(stranger, boardId, 0);
      const missing = await changes(owner, randomUUID(), 0);
      expect(foreign.statusCode).toBe(404);
      expect(missing.statusCode).toBe(404);
      expect(foreign.json().code).toBe('BOARD_NOT_FOUND');
      expect(foreign.json().message).toBe(missing.json().message);

      await api(owner, 'DELETE', `/boards/${boardId}/members/${editor.id}`);
      expect((await changes(editor, boardId, 0)).statusCode).toBe(404);
    });

    it('журнал не содержит ничего сверх контракта событий и ничего с других досок', async () => {
      const opId = randomUUID();
      const boardId = await createBoard([[editor, 'editor']]);
      const other = await createBoard();
      const otherColumn = await createColumn(other, 'Чужая колонка');
      await api(owner, 'PATCH', `/boards/${other}`, { title: 'Секретная доска' });

      const columnId = await createColumn(boardId);
      await api(
        owner,
        'POST',
        `/boards/${boardId}/columns/${columnId}/cards`,
        { title: 'Карточка', isAdmin: true, secret: 'x' },
        { opId, clientId: 'tab' },
      );
      await api(owner, 'POST', `/boards/${boardId}/members`, {
        email: viewer.email,
        role: 'viewer',
      });
      await api(owner, 'PATCH', `/boards/${boardId}`, { title: 'Доска' });

      const body: ChangesResponse = (await changes(editor, boardId, 0)).json();
      expect(body.changes).toHaveLength(4);
      for (const change of body.changes) {
        const shape = boardEventSchemas[change.type as BoardEventName].shape;
        expect(Object.keys(change.payload).sort()).toEqual(Object.keys(shape).sort());
        expect(change.payload.boardId).toBe(boardId);
      }
      // Участник — только публичные поля, без хеша пароля и прочего
      const member = body.changes.find((c) => c.type === 'members:changed')?.payload.member;
      expect(member).toEqual({
        id: viewer.id,
        name: viewer.name,
        email: viewer.email,
        role: 'viewer',
      });

      const raw = JSON.stringify(body);
      for (const secret of [
        owner.token,
        opId,
        'passwordHash',
        'isAdmin',
        'Секретная доска',
        'Чужая колонка',
        otherColumn,
      ]) {
        expect(raw).not.toContain(secret);
      }
      // В самой базе тоже
      const stored = JSON.stringify(await journal(boardId));
      expect(stored).not.toContain(owner.token);
      expect(stored).not.toContain('passwordHash');
      expect(stored).not.toContain('isAdmin');
    });
  });

  // ——— X-Op-Id ———

  describe('идемпотентность по X-Op-Id', () => {
    it('повтор создания карточки не дублирует её и возвращает тот же ответ', async () => {
      const boardId = await createBoard([[editor, 'editor']]);
      const columnId = await createColumn(boardId);
      const events = await joined(editor, boardId);
      const opId = randomUUID();
      const path = `/boards/${boardId}/columns/${columnId}/cards`;

      const first = await api(owner, 'POST', path, { title: 'Один раз' }, { opId });
      const second = await api(owner, 'POST', path, { title: 'Один раз' }, { opId });
      // Тело повтора может быть даже другим: применяется только первое
      const third = await api(owner, 'POST', path, { title: 'Другое' }, { opId });
      await settle();

      expect(first.statusCode).toBe(201);
      expect(first.headers['x-op-replayed']).toBeUndefined();
      for (const repeat of [second, third]) {
        expect(repeat.statusCode).toBe(201);
        expect(repeat.json()).toEqual(first.json());
        expect(repeat.headers['x-op-replayed']).toBe('true');
      }
      expect(await cardsIn(columnId)).toHaveLength(1);
      expect(await versionOf(boardId)).toBe(2);
      expect((await journal(boardId)).map((row) => row.type)).toEqual([
        'column:created',
        'card:created',
      ]);
      expect(events.map((e) => e.event)).toEqual(['card:created']);
      expect(
        await app.prisma.appliedOperation.findMany({ where: { userId: owner.id, opId } }),
      ).toEqual([expect.objectContaining({ boardId, status: 201, responseBody: first.json() })]);
    });

    it('повтор удаления и переноса возвращает исходный статус, а не 404', async () => {
      const boardId = await createBoard();
      const columnId = await createColumn(boardId);
      const a = await createCard(boardId, columnId, 'a');
      const b = await createCard(boardId, columnId, 'b');

      const moveOp = randomUUID();
      const move = () =>
        api(
          owner,
          'POST',
          `/boards/${boardId}/cards/${a.id}/move`,
          { columnId, afterCardId: b.id, beforeCardId: null },
          { opId: moveOp },
        );
      const moved = await move();
      expect(moved.statusCode).toBe(200);
      // Второй раз тот же перенос дал бы 409 (соседи уже другие): повтор отдаёт исходный ответ
      expect((await move()).json()).toEqual(moved.json());

      const deleteOp = randomUUID();
      const remove = () =>
        api(owner, 'DELETE', `/boards/${boardId}/cards/${b.id}`, undefined, { opId: deleteOp });
      expect((await remove()).statusCode).toBe(204);
      const again = await remove();
      expect(again.statusCode).toBe(204);
      expect(again.body).toBe('');
      expect(await versionOf(boardId)).toBe(5);
    });

    it('два одновременных запроса с одним X-Op-Id: применяется один, оба получают его ответ', async () => {
      const boardId = await createBoard([[editor, 'editor']]);
      const columnId = await createColumn(boardId);
      const events = await joined(editor, boardId);
      const opId = randomUUID();
      const path = `/boards/${boardId}/columns/${columnId}/cards`;

      const results = await Promise.all(
        Array.from({ length: 5 }, () => api(owner, 'POST', path, { title: 'Гонка' }, { opId })),
      );
      await settle();

      expect(results.map((res) => res.statusCode)).toEqual([201, 201, 201, 201, 201]);
      const bodies = results.map((res) => res.json());
      expect(new Set(bodies.map((body) => body.id)).size).toBe(1);
      expect(await cardsIn(columnId)).toHaveLength(1);
      expect(await versionOf(boardId)).toBe(2);
      expect(events).toHaveLength(1);
    });

    it('два одновременных создания доски с одним X-Op-Id создают одну доску', async () => {
      const opId = randomUUID();
      const results = await Promise.all(
        Array.from({ length: 3 }, () => api(owner, 'POST', '/boards', { title: 'Раз' }, { opId })),
      );
      const ids = new Set(results.map((res) => res.json().id as string));
      createdBoards.push(...ids);
      expect(results.map((res) => res.statusCode)).toEqual([201, 201, 201]);
      expect(ids.size).toBe(1);
    });

    it('без X-Op-Id поведение прежнее: повтор создаёт вторую карточку', async () => {
      const boardId = await createBoard();
      const columnId = await createColumn(boardId);
      await createCard(boardId, columnId, 'x');
      await createCard(boardId, columnId, 'x');
      expect(await cardsIn(columnId)).toHaveLength(2);
    });

    it('X-Op-Id не UUID — 400 INVALID_OP_ID; тот же X-Op-Id на другой доске — 409 OP_ID_CONFLICT', async () => {
      const boardId = await createBoard();
      const other = await createBoard();
      const bad = await api(
        owner,
        'POST',
        `/boards/${boardId}/columns`,
        { title: 'x' },
        {
          opId: 'not-a-uuid',
        },
      );
      expect(bad.statusCode).toBe(400);
      expect(bad.json().code).toBe('INVALID_OP_ID');

      const opId = randomUUID();
      await api(owner, 'POST', `/boards/${boardId}/columns`, { title: 'x' }, { opId });
      const reused = await api(owner, 'POST', `/boards/${other}/columns`, { title: 'x' }, { opId });
      expect(reused.statusCode).toBe(409);
      expect(reused.json().code).toBe('OP_ID_CONFLICT');
      expect(await versionOf(other)).toBe(0);
    });

    it('X-Op-Id у каждого пользователя свой', async () => {
      const boardId = await createBoard([[editor, 'editor']]);
      const opId = randomUUID();
      await api(owner, 'POST', `/boards/${boardId}/columns`, { title: 'Оля' }, { opId });
      const res = await api(
        editor,
        'POST',
        `/boards/${boardId}/columns`,
        { title: 'Эдик' },
        {
          opId,
        },
      );
      expect(res.statusCode).toBe(201);
      expect(res.json().title).toBe('Эдик');
      expect(await versionOf(boardId)).toBe(2);
    });

    it('операция применена, потом права отобрали: повтор получает исходный ответ, не 403', async () => {
      const boardId = await createBoard([[editor, 'editor']]);
      const columnId = await createColumn(boardId);
      const opId = randomUUID();
      const path = `/boards/${boardId}/columns/${columnId}/cards`;
      const first = await api(editor, 'POST', path, { title: 'Успел' }, { opId });
      await api(owner, 'PATCH', `/boards/${boardId}/members/${editor.id}`, { role: 'viewer' });

      const repeat = await api(editor, 'POST', path, { title: 'Успел' }, { opId });
      expect(repeat.statusCode).toBe(201);
      expect(repeat.json()).toEqual(first.json());

      // Новая операция уже не проходит, с понятным кодом
      const fresh = await api(editor, 'POST', path, { title: 'Не успел' }, { opId: randomUUID() });
      expect(fresh.statusCode).toBe(403);
      expect(fresh.json().code).toBe('INSUFFICIENT_ROLE');
    });

    it('неудачная операция не запоминается: после исправления тот же X-Op-Id применяется', async () => {
      const boardId = await createBoard();
      const columnId = await createColumn(boardId);
      const opId = randomUUID();
      const ghost = randomUUID();

      const failed = await api(
        owner,
        'PATCH',
        `/boards/${boardId}/cards/${ghost}`,
        { title: 'x' },
        { opId },
      );
      expect(failed.statusCode).toBe(404);
      expect(await app.prisma.appliedOperation.count({ where: { opId } })).toBe(0);

      const ok = await api(
        owner,
        'POST',
        `/boards/${boardId}/columns/${columnId}/cards`,
        {
          title: 'Теперь да',
        },
        { opId },
      );
      expect(ok.statusCode).toBe(201);
    });
  });

  // ——— Клиентский id ———

  describe('создание с клиентским id', () => {
    it('карточка с клиентским id: сразу переносится и правится; повтор — тот же ответ без дубля', async () => {
      const boardId = await createBoard();
      const left = await createColumn(boardId, 'L');
      const right = await createColumn(boardId, 'R');
      const id = randomUUID();
      const path = `/boards/${boardId}/columns/${left}/cards`;

      const created = await api(owner, 'POST', path, { id, title: 'Офлайн' });
      expect(created.statusCode).toBe(201);
      expect(created.json()).toMatchObject({ id, columnId: left, title: 'Офлайн' });

      const moved = await api(owner, 'POST', `/boards/${boardId}/cards/${id}/move`, {
        columnId: right,
        afterCardId: null,
        beforeCardId: null,
      });
      expect(moved.statusCode).toBe(200);
      expect(
        (await api(owner, 'PATCH', `/boards/${boardId}/cards/${id}`, { title: 'Правка' }))
          .statusCode,
      ).toBe(200);
      const versionBefore = await versionOf(boardId);

      // Ответ на создание потерялся, клиент повторяет: дубля нет, версия не меняется
      const repeat = await api(owner, 'POST', path, { id, title: 'Офлайн' });
      expect(repeat.statusCode).toBe(201);
      expect(repeat.json()).toEqual({ ...moved.json(), title: 'Правка' });
      expect(repeat.headers['x-op-replayed']).toBe('true');
      expect(await versionOf(boardId)).toBe(versionBefore);
      expect(await app.prisma.card.count({ where: { id } })).toBe(1);
    });

    it('колонка с клиентским id и её повтор', async () => {
      const boardId = await createBoard();
      const id = randomUUID();
      const first = await api(owner, 'POST', `/boards/${boardId}/columns`, { id, title: 'К' });
      const repeat = await api(owner, 'POST', `/boards/${boardId}/columns`, { id, title: 'К' });
      expect(first.statusCode).toBe(201);
      expect(first.json().id).toBe(id);
      expect(repeat.statusCode).toBe(201);
      expect(repeat.json()).toEqual(first.json());
      expect(await versionOf(boardId)).toBe(1);
    });

    it('id занят на другой доске или другим пользователем — 409 ID_CONFLICT', async () => {
      const boardId = await createBoard([[editor, 'editor']]);
      const other = await createBoard();
      const columnId = await createColumn(boardId);
      const otherColumn = await createColumn(other);
      const id = randomUUID();
      await api(owner, 'POST', `/boards/${other}/columns/${otherColumn}/cards`, { id, title: 'a' });

      const elsewhere = await api(owner, 'POST', `/boards/${boardId}/columns/${columnId}/cards`, {
        id,
        title: 'b',
      });
      expect(elsewhere.statusCode).toBe(409);
      expect(elsewhere.json().code).toBe('ID_CONFLICT');

      const mine = randomUUID();
      await api(owner, 'POST', `/boards/${boardId}/columns/${columnId}/cards`, {
        id: mine,
        title: 'c',
      });
      const byOther = await api(editor, 'POST', `/boards/${boardId}/columns/${columnId}/cards`, {
        id: mine,
        title: 'd',
      });
      expect(byOther.statusCode).toBe(409);
      expect(byOther.json().code).toBe('ID_CONFLICT');

      // Id колонки как id новой колонки на другой доске — тоже конфликт
      const columnClash = await api(owner, 'POST', `/boards/${boardId}/columns`, {
        id: otherColumn,
        title: 'e',
      });
      expect(columnClash.statusCode).toBe(409);
      expect(await cardsIn(columnId)).toHaveLength(1);
    });

    it('повтор создания уже удалённой карточки не воскрешает её: 404 CARD_NOT_FOUND', async () => {
      const boardId = await createBoard();
      const columnId = await createColumn(boardId);
      const id = randomUUID();
      const path = `/boards/${boardId}/columns/${columnId}/cards`;
      await api(owner, 'POST', path, { id, title: 'Был' });
      await api(owner, 'DELETE', `/boards/${boardId}/cards/${id}`);

      const repeat = await api(owner, 'POST', path, { id, title: 'Был' });
      expect(repeat.statusCode).toBe(404);
      expect(repeat.json().code).toBe('CARD_NOT_FOUND');
      expect(await app.prisma.card.count({ where: { id } })).toBe(0);
    });
  });

  // ——— Коды ошибок ———

  describe('машинные коды ошибок для воспроизведения очереди', () => {
    it('404 удалённой сущности, 403 без прав, 409 конфликта позиции', async () => {
      const boardId = await createBoard([[viewer, 'viewer']]);
      const columnId = await createColumn(boardId);
      const a = await createCard(boardId, columnId, 'a');
      const b = await createCard(boardId, columnId, 'b');
      const c = await createCard(boardId, columnId, 'c');
      const ghost = randomUUID();

      const cases: [Promise<{ statusCode: number; json(): { code: string } }>, number, string][] = [
        [
          api(owner, 'PATCH', `/boards/${boardId}/cards/${ghost}`, { title: 'x' }),
          404,
          'CARD_NOT_FOUND',
        ],
        [api(owner, 'DELETE', `/boards/${boardId}/columns/${ghost}`), 404, 'COLUMN_NOT_FOUND'],
        [api(owner, 'PATCH', `/boards/${ghost}`, { title: 'x' }), 404, 'BOARD_NOT_FOUND'],
        [
          api(viewer, 'PATCH', `/boards/${boardId}/cards/${a.id}`, { title: 'x' }),
          403,
          'INSUFFICIENT_ROLE',
        ],
        [
          // b встаёт между a и c (она и так там): это успешный перенос
          api(owner, 'POST', `/boards/${boardId}/cards/${b.id}/move`, {
            columnId,
            afterCardId: a.id,
            beforeCardId: c.id,
          }),
          200,
          '',
        ],
        [
          api(owner, 'POST', `/boards/${boardId}/cards/${c.id}/move`, {
            columnId,
            afterCardId: null,
            beforeCardId: b.id,
          }),
          409,
          'POSITION_CONFLICT',
        ],
        [
          api(owner, 'POST', `/boards/${boardId}/cards/${a.id}/move`, {
            columnId,
            afterCardId: a.id,
            beforeCardId: null,
          }),
          400,
          'INVALID_NEIGHBOUR',
        ],
      ];
      for (const [request, status, code] of cases) {
        const res = await request;
        expect(res.statusCode).toBe(status);
        if (code) expect(res.json().code).toBe(code);
      }
    });
  });

  // ——— Откат ———

  describe('откат транзакции', () => {
    it('неудачная запись: ни строки журнала, ни AppliedOperation, ни события, версия та же', async () => {
      const boardId = await createBoard([[editor, 'editor']]);
      const columnId = await createColumn(boardId);
      const a = await createCard(boardId, columnId, 'a');
      const b = await createCard(boardId, columnId, 'b');
      const events = await joined(editor, boardId);
      const opId = randomUUID();

      const res = await api(
        owner,
        'POST',
        `/boards/${boardId}/cards/${a.id}/move`,
        { columnId, afterCardId: b.id, beforeCardId: randomUUID() },
        { opId },
      );
      await settle();

      expect(res.statusCode).toBe(409);
      expect(await versionOf(boardId)).toBe(3);
      expect(await journal(boardId)).toHaveLength(3);
      expect(await app.prisma.appliedOperation.count({ where: { opId } })).toBe(0);
      expect(events).toEqual([]);
    });

    it('сбой уже после записи в журнал: откатывается всё — карточка, журнал, версия, событие', async () => {
      const boardId = await createBoard([[editor, 'editor']]);
      const other = await createBoard();
      const columnId = await createColumn(boardId);
      const events = await joined(editor, boardId);
      const opId = randomUUID();

      // Параллельная транзакция держит тот же X-Op-Id (для другой доски) незакоммиченным.
      // Запрос пройдёт bumpVersion, создание карточки и recordChange и встанет на уникальном
      // индексе AppliedOperation; после коммита параллельной транзакции он упадёт и откатится
      let request: ReturnType<typeof api> | null = null;
      await app.prisma.$transaction(
        async (tx) => {
          await tx.appliedOperation.create({
            data: { userId: owner.id, opId, boardId: other, status: 201, responseBody: {} },
          });
          request = api(
            owner,
            'POST',
            `/boards/${boardId}/columns/${columnId}/cards`,
            { title: 'Откатится' },
            { opId },
          );
          // Ждём, пока запрос встанет на блокировке индекса
          for (let i = 0; i < 100; i += 1) {
            const [row] = await app.prisma.$queryRaw<{ waiting: number }[]>`
              SELECT count(*)::int AS waiting FROM pg_stat_activity
              WHERE wait_event_type = 'Lock' AND query LIKE '%AppliedOperation%'`;
            if ((row?.waiting ?? 0) > 0) return;
            await new Promise((resolve) => setTimeout(resolve, 20));
          }
          throw new Error('request never blocked on the AppliedOperation index');
        },
        { timeout: 10_000 },
      );
      const res = await (request as unknown as ReturnType<typeof api>);
      await settle();

      expect(res.statusCode).toBe(409);
      expect(res.json().code).toBe('OP_ID_CONFLICT');
      expect(await cardsIn(columnId)).toHaveLength(0);
      expect(await versionOf(boardId)).toBe(1);
      expect((await journal(boardId)).map((row) => row.version)).toEqual([1]);
      expect(await app.prisma.appliedOperation.findMany({ where: { opId } })).toEqual([
        expect.objectContaining({ boardId: other }),
      ]);
      expect(events).toEqual([]);
    });
  });
});
