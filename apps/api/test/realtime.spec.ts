import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { io as connect, type Socket } from 'socket.io-client';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { type App, buildApp } from '../src/app.js';
import { loadEnv } from '../src/config/env.js';
import type { BoardRole } from '../src/generated/prisma/client.js';
import type { JoinAck, PresenceUser } from '../src/realtime/events.js';

// Интеграционный тест: настоящий HTTP-сервер на случайном порту, Postgres и Redis из docker compose

const EMAIL_PREFIX = 'realtime-spec-';
const uniqueIp = () => `10.${[0, 0, 0].map(() => Math.floor(Math.random() * 250) + 1).join('.')}`;

type Method = 'GET' | 'POST' | 'PATCH' | 'DELETE';

interface TestUser {
  id: string;
  name: string;
  email: string;
  token: string;
}

interface ChangeEvent {
  boardId: string;
  version: number;
  actorId: string;
  originClientId: string | null;
  [key: string]: unknown;
}

describe('realtime: Socket.io', () => {
  let app: App;
  let url: string;
  const sockets: Socket[] = [];
  const createdBoards: string[] = [];

  const api = (user: TestUser, method: Method, path: string, payload?: object, clientId?: string) =>
    app.inject({
      method,
      url: path,
      headers: {
        authorization: `Bearer ${user.token}`,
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

  async function createBoard(owner: TestUser, members: [TestUser, BoardRole][] = []) {
    const res = await api(owner, 'POST', '/boards', { title: 'Realtime' });
    const boardId: string = res.json().id;
    createdBoards.push(boardId);
    if (members.length > 0) {
      await app.prisma.boardMember.createMany({
        data: members.map(([user, role]) => ({ boardId, userId: user.id, role })),
      });
    }
    return boardId;
  }

  /** Подключение; без reconnection, чтобы ошибки handshake приходили один раз */
  function open(token?: unknown): Socket {
    const socket = connect(url, {
      auth: token === undefined ? {} : { token },
      transports: ['websocket'],
      reconnection: false,
      forceNew: true,
    });
    sockets.push(socket);
    return socket;
  }

  const connected = (socket: Socket) =>
    new Promise<void>((resolve, reject) => {
      if (socket.connected) return resolve();
      socket.once('connect', () => resolve());
      socket.once('connect_error', reject);
    });

  const connectError = (socket: Socket) =>
    new Promise<Error & { data?: unknown }>((resolve, reject) => {
      socket.once('connect_error', resolve);
      socket.once('connect', () => reject(new Error('connected unexpectedly')));
    });

  const join = (socket: Socket, boardId: unknown) =>
    socket.emitWithAck('board:join', { boardId }) as Promise<JoinAck>;

  async function joined(user: TestUser, boardId: string) {
    const socket = open(user.token);
    await connected(socket);
    const ack = await join(socket, boardId);
    expect(ack.ok).toBe(true);
    return { socket, ack };
  }

  /** Ждёт событие или падает по таймауту */
  const next = <T = ChangeEvent>(socket: Socket, event: string, timeout = 2000) =>
    new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`no ${event} in ${timeout}ms`)), timeout);
      socket.once(event, (payload: T) => {
        clearTimeout(timer);
        resolve(payload);
      });
    });

  /** Собирает все события сокета, чтобы потом проверить, что лишнего не пришло */
  function record(socket: Socket) {
    const events: { event: string; payload: unknown }[] = [];
    socket.onAny((event: string, payload: unknown) => events.push({ event, payload }));
    return events;
  }

  /** Даём серверу время разослать то, что он мог бы разослать */
  const settle = () => new Promise((resolve) => setTimeout(resolve, 150));

  const boardVersion = async (user: TestUser, boardId: string): Promise<number> =>
    (await api(user, 'GET', `/boards/${boardId}`)).json().version;

  const names = (users: PresenceUser[]) => users.map((u) => u.name).sort();

  beforeAll(async () => {
    app = buildApp({ env: loadEnv() });
    await app.listen({ port: 0, host: '127.0.0.1' });
    url = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
  });

  afterEach(() => {
    for (const socket of sockets.splice(0)) socket.disconnect();
  });

  afterAll(async () => {
    await app.prisma.board.deleteMany({ where: { id: { in: createdBoards } } });
    await app.prisma.user.deleteMany({ where: { email: { startsWith: EMAIL_PREFIX } } });
    await app.close();
  });

  describe('handshake', () => {
    it('без токена соединение отклоняется с понятной ошибкой', async () => {
      const error = await connectError(open());
      expect(error.message).toBe('Unauthorized');
      expect(error.data).toEqual({
        code: 'UNAUTHORIZED',
        message: 'Access token is missing, invalid or expired',
      });
    });

    it('с поддельным, чужим по подписи и истёкшим токеном тоже', async () => {
      const user = await registerUser('Аня');
      const expired = app.jwt.sign({ sub: user.id }, { clockTimestamp: Date.now() - 3_600_000 });
      const [, payload] = user.token.split('.');
      const forged = `eyJhbGciOiJIUzI1NiJ9.${payload}.c2lnbmF0dXJl`;

      for (const token of ['not-a-jwt', forged, expired, 42]) {
        expect((await connectError(open(token))).message).toBe('Unauthorized');
      }
    });

    it('с валидным токеном подключается', async () => {
      const user = await registerUser('Аня');
      await connected(open(user.token));
    });
  });

  describe('board:join', () => {
    it('участник получает версию доски и присутствующих', async () => {
      const owner = await registerUser('Оля');
      const boardId = await createBoard(owner);
      await api(owner, 'POST', `/boards/${boardId}/columns`, { title: 'Бэклог' });

      const { ack } = await joined(owner, boardId);
      expect(ack).toEqual({ ok: true, version: 1, presence: [{ id: owner.id, name: 'Оля' }] });
    });

    it('чужая доска отвечает так же, как несуществующая, и события не утекают', async () => {
      const owner = await registerUser('Оля');
      const stranger = await registerUser('Чужой');
      const boardId = await createBoard(owner);

      const socket = open(stranger.token);
      await connected(socket);
      const events = record(socket);
      const foreign = await join(socket, boardId);
      const missing = await join(socket, randomUUID());

      expect(foreign).toEqual({
        ok: false,
        error: { code: 'NOT_FOUND', message: 'Board not found' },
      });
      expect(missing).toEqual(foreign);
      expect(await join(socket, 'not-a-uuid')).toEqual({
        ok: false,
        error: { code: 'BAD_REQUEST', message: 'boardId must be a UUID' },
      });

      await api(owner, 'POST', `/boards/${boardId}/columns`, { title: 'Секрет' });
      await settle();
      expect(events).toEqual([]);
    });
  });

  describe('события об изменениях', () => {
    it('запись через HTTP рассылается второму участнику с версией, автором и clientId', async () => {
      const owner = await registerUser('Оля');
      const editor = await registerUser('Эдик');
      const boardId = await createBoard(owner, [[editor, 'editor']]);
      const { socket } = await joined(editor, boardId);

      const column = next(socket, 'column:created');
      const res = await api(
        owner,
        'POST',
        `/boards/${boardId}/columns`,
        { title: 'Бэклог' },
        'tab-a',
      );

      expect(await column).toEqual({
        boardId,
        version: 1,
        actorId: owner.id,
        originClientId: 'tab-a',
        column: res.json(),
      });

      // Без X-Client-Id поле есть, но пустое
      const card = next(socket, 'card:created');
      await api(owner, 'POST', `/boards/${boardId}/columns/${res.json().id}/cards`, {
        title: 'Задача',
      });
      expect(await card).toMatchObject({
        version: 2,
        originClientId: null,
        card: { title: 'Задача' },
      });
    });

    it('каждое изменение увеличивает версию ровно на 1, события идут по порядку', async () => {
      const owner = await registerUser('Оля');
      const viewer = await registerUser('Вика');
      const newcomer = await registerUser('Новенький');
      const boardId = await createBoard(owner, [[viewer, 'viewer']]);
      const { socket } = await joined(viewer, boardId);
      const events = record(socket);
      const base = `/boards/${boardId}`;

      expect(await boardVersion(owner, boardId)).toBe(0);
      const steps: [string, () => Promise<unknown>][] = [];
      let columnId = '';
      let otherColumnId = '';
      let cardId = '';
      steps.push([
        'column:created',
        async () => {
          columnId = (await api(owner, 'POST', `${base}/columns`, { title: 'A' })).json().id;
        },
      ]);
      steps.push([
        'column:created',
        async () => {
          otherColumnId = (await api(owner, 'POST', `${base}/columns`, { title: 'B' })).json().id;
        },
      ]);
      steps.push([
        'column:updated',
        () => api(owner, 'PATCH', `${base}/columns/${columnId}`, { title: 'A2' }),
      ]);
      steps.push([
        'card:created',
        async () => {
          cardId = (
            await api(owner, 'POST', `${base}/columns/${columnId}/cards`, { title: 'x' })
          ).json().id;
        },
      ]);
      steps.push([
        'card:updated',
        () => api(owner, 'PATCH', `${base}/cards/${cardId}`, { title: 'y' }),
      ]);
      steps.push([
        'card:moved',
        () =>
          api(owner, 'POST', `${base}/cards/${cardId}/move`, {
            columnId: otherColumnId,
            afterCardId: null,
            beforeCardId: null,
          }),
      ]);
      steps.push(['card:deleted', () => api(owner, 'DELETE', `${base}/cards/${cardId}`)]);
      steps.push(['column:deleted', () => api(owner, 'DELETE', `${base}/columns/${columnId}`)]);
      steps.push(['board:updated', () => api(owner, 'PATCH', base, { title: 'Новое имя' })]);
      steps.push([
        'members:changed',
        () => api(owner, 'POST', `${base}/members`, { email: newcomer.email, role: 'viewer' }),
      ]);
      steps.push([
        'members:changed',
        () => api(owner, 'PATCH', `${base}/members/${newcomer.id}`, { role: 'editor' }),
      ]);
      steps.push(['members:changed', () => api(owner, 'DELETE', `${base}/members/${newcomer.id}`)]);

      for (const [index, [, run]] of steps.entries()) {
        await run();
        expect(await boardVersion(owner, boardId)).toBe(index + 1);
      }
      await settle();
      const changes = events.filter((e) => e.event !== 'presence:update');
      expect(changes.map((e) => e.event)).toEqual(steps.map(([event]) => event));
      expect(changes.map((e) => (e.payload as ChangeEvent).version)).toEqual(
        steps.map((_, i) => i + 1),
      );
      expect(changes.map((e) => (e.payload as { change?: string }).change).slice(-3)).toEqual([
        'added',
        'updated',
        'removed',
      ]);
    });

    it('неудачная запись не меняет версию и ничего не рассылает', async () => {
      const owner = await registerUser('Оля');
      const viewer = await registerUser('Вика');
      const boardId = await createBoard(owner, [[viewer, 'viewer']]);
      const { socket } = await joined(owner, boardId);
      const events = record(socket);

      expect(
        (await api(viewer, 'POST', `/boards/${boardId}/columns`, { title: 'Нельзя' })).statusCode,
      ).toBe(403);
      expect(
        (await api(owner, 'PATCH', `/boards/${boardId}/cards/${randomUUID()}`, { title: 'Нет' }))
          .statusCode,
      ).toBe(404);
      expect(
        (await api(owner, 'PATCH', `/boards/${boardId}/members/${owner.id}`, { role: 'viewer' }))
          .statusCode,
      ).toBe(409);

      await settle();
      expect(await boardVersion(owner, boardId)).toBe(0);
      expect(events).toEqual([]);
    });

    it('удаление доски рассылает board:deleted, после него комната пуста', async () => {
      const owner = await registerUser('Оля');
      const editor = await registerUser('Эдик');
      const boardId = await createBoard(owner, [[editor, 'editor']]);
      const { socket } = await joined(editor, boardId);

      const deleted = next(socket, 'board:deleted');
      await api(owner, 'DELETE', `/boards/${boardId}`);
      expect(await deleted).toEqual({
        boardId,
        version: 1,
        actorId: owner.id,
        originClientId: null,
      });
      expect(app.io.sockets.adapter.rooms.get(`board:${boardId}`)).toBeUndefined();
    });
  });

  describe('присутствие', () => {
    it('две вкладки одного пользователя считаются одним присутствием', async () => {
      const owner = await registerUser('Оля');
      const editor = await registerUser('Эдик');
      const boardId = await createBoard(owner, [[editor, 'editor']]);
      const { socket: watcher } = await joined(owner, boardId);

      // Первая вкладка Эдика: Оля видит его
      const arrived = next<{ users: PresenceUser[] }>(watcher, 'presence:update');
      const { socket: tab1 } = await joined(editor, boardId);
      expect(names((await arrived).users)).toEqual(['Оля', 'Эдик']);

      // Вторая вкладка: присутствие не меняется, событий нет
      const events = record(watcher);
      const { ack } = await joined(editor, boardId);
      expect(ack.ok && names(ack.presence)).toEqual(['Оля', 'Эдик']);

      // Закрыли одну вкладку: Эдик всё ещё на доске
      tab1.disconnect();
      await settle();
      expect(events).toEqual([]);

      // Закрыли вторую: Эдик ушёл
      const left = next<{ users: PresenceUser[] }>(watcher, 'presence:update');
      for (const socket of sockets.filter((s) => s !== watcher)) socket.disconnect();
      expect(names((await left).users)).toEqual(['Оля']);
    });

    it('board:leave снимает с присутствия', async () => {
      const owner = await registerUser('Оля');
      const editor = await registerUser('Эдик');
      const boardId = await createBoard(owner, [[editor, 'editor']]);
      const { socket: watcher } = await joined(owner, boardId);
      const arrived = next(watcher, 'presence:update');
      const { socket } = await joined(editor, boardId);
      await arrived;

      const left = next<{ users: PresenceUser[] }>(watcher, 'presence:update');
      expect(await socket.emitWithAck('board:leave', { boardId })).toEqual({ ok: true });
      expect(names((await left).users)).toEqual(['Оля']);
    });
  });

  describe('права', () => {
    it('удалённый участник получает members:changed, выходит из комнаты и больше ничего не получает', async () => {
      const owner = await registerUser('Оля');
      const editor = await registerUser('Эдик');
      const boardId = await createBoard(owner, [[editor, 'editor']]);
      const { socket: watcher } = await joined(owner, boardId);
      const arrived = next(watcher, 'presence:update');
      const { socket: tab1 } = await joined(editor, boardId);
      const { socket: tab2 } = await joined(editor, boardId);
      await arrived;

      const notices = [next(tab1, 'members:changed'), next(tab2, 'members:changed')];
      const presence = next<{ users: PresenceUser[] }>(watcher, 'presence:update');
      await api(owner, 'DELETE', `/boards/${boardId}/members/${editor.id}`);

      for (const notice of await Promise.all(notices)) {
        expect(notice).toMatchObject({
          boardId,
          change: 'removed',
          member: { id: editor.id, role: 'editor' },
        });
      }
      expect(names((await presence).users)).toEqual(['Оля']);

      const leaked = [...record(tab1), ...record(tab2)];
      const ownEvent = next(watcher, 'column:created');
      await api(owner, 'POST', `/boards/${boardId}/columns`, { title: 'После удаления' });
      await ownEvent;
      await settle();
      expect(leaked).toEqual([]);
      expect(tab1.connected && tab2.connected).toBe(true);
    });

    it('при смене роли участник остаётся в комнате и узнаёт новую роль', async () => {
      const owner = await registerUser('Оля');
      const editor = await registerUser('Эдик');
      const boardId = await createBoard(owner, [[editor, 'editor']]);
      const { socket } = await joined(editor, boardId);

      const notice = next(socket, 'members:changed');
      await api(owner, 'PATCH', `/boards/${boardId}/members/${editor.id}`, { role: 'viewer' });
      expect(await notice).toMatchObject({
        change: 'updated',
        member: { id: editor.id, role: 'viewer' },
      });

      const column = next(socket, 'column:created');
      await api(owner, 'POST', `/boards/${boardId}/columns`, { title: 'Видно' });
      expect(await column).toMatchObject({ column: { title: 'Видно' } });
    });
  });

  it('app.close() закрывает открытые сокеты и не зависает', async () => {
    const extra = buildApp({ env: loadEnv() });
    await extra.listen({ port: 0, host: '127.0.0.1' });
    const user = await registerUser('Аня');
    const socket = connect(`http://127.0.0.1:${(extra.server.address() as AddressInfo).port}`, {
      auth: { token: user.token },
      transports: ['websocket'],
      reconnection: false,
    });
    sockets.push(socket);
    await connected(socket);

    const disconnected = new Promise<string>((resolve) => socket.once('disconnect', resolve));
    await extra.close();
    expect(await disconnected).toBe('io server disconnect');
  });
});
