import { randomBytes, randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { HocuspocusProvider } from '@hocuspocus/provider';
import { io as connectSocketIo } from 'socket.io-client';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { WebSocket as WsClient } from 'ws';
import * as Y from 'yjs';
import { type App, buildApp } from '../src/app.js';
import type { CollabOptions } from '../src/collab/collab.plugin.js';
import { loadEnv } from '../src/config/env.js';
import type { BoardRole } from '../src/generated/prisma/client.js';

// Интеграционный тест: настоящий сервер на случайном порту, Postgres и Redis из docker compose

const EMAIL_PREFIX = 'collab-spec-';
const uniqueIp = () => `10.${[0, 0, 0].map(() => Math.floor(Math.random() * 250) + 1).join('.')}`;

/** Короткий debounce и маленький лимит документа, чтобы тесты шли быстро */
const COLLAB: Partial<CollabOptions> = {
  debounce: 100,
  maxDebounce: 300,
  maxDocumentBytes: 64 * 1024,
  maxMessageBytes: 256 * 1024,
};

interface TestUser {
  id: string;
  email: string;
  token: string;
}

interface Client {
  provider: HocuspocusProvider;
  doc: Y.Doc;
  text: () => string;
  type: (value: string) => void;
  failures: string[];
}

/** Ждёт условие, проверяя его каждые 20 мс */
async function until(
  condition: () => boolean | Promise<boolean>,
  timeout = 3000,
  what = 'condition',
) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`timeout waiting for ${what}`);
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function start(collab: Partial<CollabOptions> = COLLAB) {
  const app = buildApp({ env: loadEnv(), collab });
  await app.listen({ port: 0, host: '127.0.0.1' });
  const { port } = app.server.address() as AddressInfo;
  return { app, port };
}

describe('коллаб-сервер (Hocuspocus на /collab)', () => {
  let app: App;
  let port: number;
  const providers: HocuspocusProvider[] = [];
  const createdBoards: string[] = [];

  async function registerUser(): Promise<TestUser> {
    const email = `${EMAIL_PREFIX}${randomUUID()}@example.com`;
    const res = await app.inject({
      method: 'POST',
      url: '/auth/register',
      remoteAddress: uniqueIp(),
      payload: { email, password: 'correct horse battery', name: 'Collab' },
    });
    const { accessToken, user } = res.json();
    return { id: user.id, email, token: accessToken };
  }

  const api = (
    user: TestUser,
    method: 'POST' | 'PATCH' | 'DELETE',
    url: string,
    payload?: object,
  ) =>
    app.inject({
      method,
      url,
      headers: { authorization: `Bearer ${user.token}` },
      ...(payload ? { payload } : {}),
    });

  /** Доска с одной карточкой; members — кого ещё добавить и с какой ролью */
  async function cardOnBoard(owner: TestUser, members: [TestUser, BoardRole][] = []) {
    const boardId: string = (await api(owner, 'POST', '/boards', { title: 'Collab' })).json().id;
    createdBoards.push(boardId);
    const columnId: string = (
      await api(owner, 'POST', `/boards/${boardId}/columns`, { title: 'Колонка' })
    ).json().id;
    const cardId: string = (
      await api(owner, 'POST', `/boards/${boardId}/columns/${columnId}/cards`, {
        title: 'Карточка',
      })
    ).json().id;
    if (members.length > 0) {
      await app.prisma.boardMember.createMany({
        data: members.map(([user, role]) => ({ boardId, userId: user.id, role })),
      });
    }
    return { boardId, columnId, cardId };
  }

  function open(name: string, token: string | null, onPort = port): Client {
    const doc = new Y.Doc();
    const failures: string[] = [];
    const provider = new HocuspocusProvider({
      url: `ws://127.0.0.1:${onPort}/collab`,
      name,
      token,
      document: doc,
      onAuthenticationFailed: ({ reason }) => failures.push(reason),
    });
    providers.push(provider);
    const text = doc.getText('description');
    return {
      provider,
      doc,
      failures,
      text: () => text.toString(),
      type: (value) => text.insert(text.length, value),
    };
  }

  async function synced(client: Client) {
    await until(() => client.provider.isSynced, 3000, 'provider sync');
    return client;
  }

  const storedText = async (cardId: string, store = app): Promise<string | null> => {
    const row = await store.prisma.cardDocument.findUnique({ where: { cardId } });
    if (!row) return null;
    const doc = new Y.Doc();
    Y.applyUpdate(doc, new Uint8Array(row.state));
    return doc.getText('description').toString();
  };

  /** Соединения пользователя с документом карточки на сервере */
  const serverConnections = (cardId: string, userId: string, on = app) => {
    const document = on.collab.hocuspocus.documents.get(`card:${cardId}`);
    return document
      ? [...document.connections.keys()].filter((c) => c.context.userId === userId).length
      : 0;
  };

  beforeAll(async () => {
    ({ app, port } = await start());
  });

  afterEach(() => {
    for (const provider of providers.splice(0)) provider.destroy();
  });

  afterAll(async () => {
    // CardDocument удаляются каскадом вместе с карточками и досками
    await app.prisma.board.deleteMany({ where: { id: { in: createdBoards } } });
    await app.prisma.user.deleteMany({ where: { email: { startsWith: EMAIL_PREFIX } } });
    await app.close();
  });

  describe('авторизация', () => {
    it('без токена и с плохим токеном отказ', async () => {
      const owner = await registerUser();
      const { cardId } = await cardOnBoard(owner);
      const expired = app.jwt.sign({ sub: owner.id }, { clockTimestamp: Date.now() - 3_600_000 });

      for (const token of [null, '', 'not-a-jwt', expired]) {
        const client = open(`card:${cardId}`, token);
        await until(() => client.failures.length > 0, 3000, `auth failure for ${String(token)}`);
        expect(client.failures[0]).toBe('unauthorized');
        expect(client.provider.isAuthenticated).toBe(false);
      }
    });

    it('чужая и несуществующая карточка: одинаковый отказ', async () => {
      const owner = await registerUser();
      const stranger = await registerUser();
      const { cardId } = await cardOnBoard(owner);

      const foreign = open(`card:${cardId}`, stranger.token);
      const missing = open(`card:${randomUUID()}`, stranger.token);
      await until(() => foreign.failures.length > 0 && missing.failures.length > 0);
      expect(foreign.failures).toEqual(['not-found']);
      expect(missing.failures).toEqual(['not-found']);
    });

    it('имя документа только card:<uuid>', async () => {
      const owner = await registerUser();
      const { boardId } = await cardOnBoard(owner);

      for (const name of [`board:${boardId}`, 'card:not-a-uuid', boardId, 'card:']) {
        const client = open(name, owner.token);
        await until(() => client.failures.length > 0, 3000, `rejection of ${name}`);
        expect(client.failures[0]).toBe('invalid-document-name');
      }
    });

    it('owner и editor пишут, viewer только читает', async () => {
      const owner = await registerUser();
      const editor = await registerUser();
      const viewer = await registerUser();
      const { cardId } = await cardOnBoard(owner, [
        [editor, 'editor'],
        [viewer, 'viewer'],
      ]);

      const scopes = await Promise.all(
        [owner, editor, viewer].map(async (user) => {
          const client = await synced(open(`card:${cardId}`, user.token));
          return client.provider.authorizedScope;
        }),
      );
      expect(scopes).toEqual(['read-write', 'read-write', 'readonly']);
    });
  });

  describe('совместное редактирование', () => {
    it('два клиента видят правки друг друга', async () => {
      const owner = await registerUser();
      const editor = await registerUser();
      const { cardId } = await cardOnBoard(owner, [[editor, 'editor']]);

      const a = await synced(open(`card:${cardId}`, owner.token));
      const b = await synced(open(`card:${cardId}`, editor.token));

      a.type('Привет');
      await until(() => b.text() === 'Привет', 3000, 'text at B');
      b.type(', мир');
      await until(() => a.text() === 'Привет, мир', 3000, 'text at A');
    });

    it('правки viewer не доходят до других и не сохраняются', async () => {
      const owner = await registerUser();
      const viewer = await registerUser();
      const { cardId } = await cardOnBoard(owner, [[viewer, 'viewer']]);

      const writer = await synced(open(`card:${cardId}`, owner.token));
      const reader = await synced(open(`card:${cardId}`, viewer.token));

      writer.type('от владельца');
      await until(() => reader.text() === 'от владельца', 3000, 'viewer reads');

      reader.type(' + взлом');
      writer.type('.');
      await until(async () => (await storedText(cardId)) === 'от владельца.', 3000, 'stored text');
      await sleep(300);
      expect(writer.text()).toBe('от владельца.');
      expect(await storedText(cardId)).toBe('от владельца.');
    });

    it('сохраняет в Postgres с debounce, пока клиент подключён', async () => {
      const owner = await registerUser();
      const { cardId } = await cardOnBoard(owner);
      const writer = await synced(open(`card:${cardId}`, owner.token));

      writer.type('Описание');
      // debounce 100 мс: в базе появляется, хотя соединение открыто
      await until(async () => (await storedText(cardId)) === 'Описание', 3000, 'debounced store');
      expect(serverConnections(cardId, owner.id)).toBe(1);
    });

    it('при остановке сохраняет несохранённое и загружает после перезапуска', async () => {
      const owner = await registerUser();
      const { cardId } = await cardOnBoard(owner);
      // Длинный debounce: сохранить успеет только остановка сервера
      const other = await start({ ...COLLAB, debounce: 60_000, maxDebounce: 120_000 });

      const writer = await synced(open(`card:${cardId}`, owner.token, other.port));
      writer.type('Описание целиком');
      const serverText = () =>
        other.app.collab.hocuspocus.documents
          .get(`card:${cardId}`)
          ?.getText('description')
          .toString();
      await until(() => serverText() === 'Описание целиком', 3000, 'update reached server');
      expect(await storedText(cardId)).toBeNull();

      await other.app.close();
      expect(await storedText(cardId)).toBe('Описание целиком');

      const restarted = await start();
      try {
        const reader = await synced(open(`card:${cardId}`, owner.token, restarted.port));
        expect(reader.text()).toBe('Описание целиком');
      } finally {
        for (const provider of providers.splice(0)) provider.destroy();
        await restarted.app.close();
      }
    });

    it('сохраняет при закрытии последнего соединения, не дожидаясь maxDebounce', async () => {
      const slow = await start({ ...COLLAB, debounce: 60_000, maxDebounce: 120_000 });
      try {
        const owner = await registerUser();
        const { cardId } = await cardOnBoard(owner);
        const writer = await synced(open(`card:${cardId}`, owner.token, slow.port));
        writer.type('до отключения');
        await until(() => slow.app.collab.hocuspocus.getDocumentsCount() === 1);
        await sleep(100);
        expect(await storedText(cardId)).toBeNull();

        writer.provider.destroy();
        await until(
          async () => (await storedText(cardId)) === 'до отключения',
          3000,
          'store on unload',
        );
      } finally {
        await slow.app.close();
      }
    });
  });

  describe('права и удаление', () => {
    it('удалённый участник теряет соединение, его правки больше никуда не доходят', async () => {
      const owner = await registerUser();
      const editor = await registerUser();
      const { boardId, cardId } = await cardOnBoard(owner, [[editor, 'editor']]);
      const a = await synced(open(`card:${cardId}`, owner.token));
      const b = await synced(open(`card:${cardId}`, editor.token));
      expect(serverConnections(cardId, editor.id)).toBe(1);

      await api(owner, 'DELETE', `/boards/${boardId}/members/${editor.id}`);
      await until(() => serverConnections(cardId, editor.id) === 0, 3000, 'editor disconnected');

      b.type('после удаления');
      await sleep(500);
      expect(a.text()).toBe('');
      expect(serverConnections(cardId, editor.id)).toBe(0);
    });

    it('понижение до viewer закрывает соединение на запись; новое уже только для чтения', async () => {
      const owner = await registerUser();
      const editor = await registerUser();
      const { boardId, cardId } = await cardOnBoard(owner, [[editor, 'editor']]);
      await synced(open(`card:${cardId}`, editor.token));
      await until(() => serverConnections(cardId, editor.id) === 1);

      await api(owner, 'PATCH', `/boards/${boardId}/members/${editor.id}`, { role: 'viewer' });
      await until(
        () => {
          const document = app.collab.hocuspocus.documents.get(`card:${cardId}`);
          const own = document
            ? [...document.connections.keys()].filter((c) => c.context.userId === editor.id)
            : [];
          return own.every((c) => c.readOnly);
        },
        3000,
        'write connection closed',
      );

      const again = await synced(open(`card:${cardId}`, editor.token));
      expect(again.provider.authorizedScope).toBe('readonly');
    });

    it('удаление карточки закрывает документ и удаляет CardDocument', async () => {
      const owner = await registerUser();
      const { boardId, cardId } = await cardOnBoard(owner);
      const writer = await synced(open(`card:${cardId}`, owner.token));
      writer.type('скоро исчезнет');
      await until(async () => (await storedText(cardId)) !== null, 3000, 'stored');

      await api(owner, 'DELETE', `/boards/${boardId}/cards/${cardId}`);
      await until(() => serverConnections(cardId, owner.id) === 0, 3000, 'document closed');

      // Даже если клиент продолжает печатать, документ не воскресает в базе
      writer.type(' ещё');
      await sleep(500);
      expect(await app.prisma.cardDocument.count({ where: { cardId } })).toBe(0);
    });

    it('удаление доски закрывает документы всех её карточек', async () => {
      const owner = await registerUser();
      const { boardId, columnId, cardId } = await cardOnBoard(owner);
      const second: string = (
        await api(owner, 'POST', `/boards/${boardId}/columns/${columnId}/cards`, { title: 'Ещё' })
      ).json().id;
      const one = await synced(open(`card:${cardId}`, owner.token));
      const two = await synced(open(`card:${second}`, owner.token));
      one.type('a');
      two.type('b');
      await until(
        async () =>
          (await app.prisma.cardDocument.count({ where: { cardId: { in: [cardId, second] } } })) ===
          2,
      );

      await api(owner, 'DELETE', `/boards/${boardId}`);
      await until(
        () => serverConnections(cardId, owner.id) + serverConnections(second, owner.id) === 0,
        3000,
        'documents closed',
      );
      expect(
        await app.prisma.cardDocument.count({ where: { cardId: { in: [cardId, second] } } }),
      ).toBe(0);
    });
  });

  describe('лимиты и устойчивость', () => {
    it('мусор от клиента не роняет сервер', async () => {
      const raw = new WsClient(`ws://127.0.0.1:${port}/collab`);
      await new Promise((resolve, reject) => {
        raw.once('open', resolve);
        raw.once('error', reject);
      });
      const closed = new Promise<number>((resolve) => raw.once('close', (code) => resolve(code)));
      raw.send(randomBytes(64));
      raw.send('{"не": "yjs"}');
      raw.send(new Uint8Array([0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x01]));
      raw.send(Buffer.alloc(0));
      await Promise.race([closed, sleep(500)]);
      raw.terminate();

      // Сервер жив и обслуживает нормальных клиентов
      const owner = await registerUser();
      const editor = await registerUser();
      const { cardId } = await cardOnBoard(owner, [[editor, 'editor']]);
      const a = await synced(open(`card:${cardId}`, owner.token));
      const b = await synced(open(`card:${cardId}`, editor.token));
      a.type('живой');
      await until(() => b.text() === 'живой');
    });

    it('слишком большое сообщение закрывает соединение (1009)', async () => {
      const raw = new WsClient(`ws://127.0.0.1:${port}/collab`);
      await new Promise((resolve) => raw.once('open', resolve));
      const closed = new Promise<number>((resolve) => raw.once('close', (code) => resolve(code)));
      raw.send(Buffer.alloc((COLLAB.maxMessageBytes ?? 0) + 1));
      expect(await closed).toBe(1009);
    });

    it('документ больше лимита не растёт: соединение закрывается, лишнее не сохраняется', async () => {
      const owner = await registerUser();
      const editor = await registerUser();
      const { cardId } = await cardOnBoard(owner, [[editor, 'editor']]);
      const a = await synced(open(`card:${cardId}`, owner.token));
      const b = await synced(open(`card:${cardId}`, editor.token));
      a.type('начало');
      await until(() => b.text() === 'начало');

      // ~100 КБ при лимите документа 64 КБ (одно сообщение меньше лимита сообщения)
      a.type('x'.repeat(100 * 1024));
      await until(() => serverConnections(cardId, owner.id) === 0, 3000, 'writer disconnected');
      await sleep(300);
      expect(b.text()).toBe('начало');
      expect(await storedText(cardId)).toBe('начало');
    });

    it('Socket.io и /collab живут на одном порту и не мешают друг другу', async () => {
      const owner = await registerUser();
      const { boardId, cardId } = await cardOnBoard(owner);

      const socket = connectSocketIo(`http://127.0.0.1:${port}`, {
        auth: { token: owner.token },
        transports: ['websocket'],
        reconnection: false,
        forceNew: true,
      });
      try {
        await new Promise<void>((resolve, reject) => {
          socket.once('connect', () => resolve());
          socket.once('connect_error', reject);
        });
        expect((await socket.emitWithAck('board:join', { boardId })).ok).toBe(true);

        const writer = await synced(open(`card:${cardId}`, owner.token));
        // engine.io через 1 с закрывает «чужие» upgrade-соединения, которые никто не принял:
        // соединение /collab должно это пережить
        await sleep(1300);
        expect(serverConnections(cardId, owner.id)).toBe(1);
        writer.type('ok');
        await until(async () => (await storedText(cardId)) === 'ok');
        expect(socket.connected).toBe(true);

        // Неизвестный путь не принимается никем
        const stray = new WsClient(`ws://127.0.0.1:${port}/unknown`);
        const outcome = await new Promise<string>((resolve) => {
          stray.once('open', () => resolve('open'));
          stray.once('error', () => resolve('error'));
          stray.once('close', () => resolve('close'));
        });
        expect(outcome).not.toBe('open');
      } finally {
        socket.disconnect();
      }
    });
  });
});
