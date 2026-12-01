import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { type Connection, Hocuspocus } from '@hocuspocus/server';
import type { FastifyInstance } from 'fastify';
import fp from 'fastify-plugin';
import { type RawData, WebSocketServer } from 'ws';
import * as Y from 'yjs';
import { z } from 'zod';
import type { BoardRole } from '../generated/prisma/client.js';
import type { BoardEvent } from '../realtime/events.js';
import { type DocumentStore, PrismaDocumentStore } from './document-store.js';

/** WebSocket-путь коллаб-сервера на том же HTTP-сервере и порту, что и API */
export const COLLAB_PATH = '/collab';

const MB = 1024 * 1024;

export interface CollabOptions {
  documentStore?: DocumentStore;
  /** Через сколько мс тишины сохранять документ */
  debounce: number;
  /** Не дольше скольких мс копить изменения без сохранения */
  maxDebounce: number;
  /** Максимальный размер одного WebSocket-сообщения */
  maxMessageBytes: number;
  /** Максимальный размер состояния документа */
  maxDocumentBytes: number;
}

export const defaultCollabOptions: CollabOptions = {
  debounce: 2000,
  maxDebounce: 10_000,
  maxMessageBytes: MB,
  maxDocumentBytes: MB,
};

/** Контекст соединения: кто и к какой карточке какой доски подключён */
export interface CollabContext {
  userId: string;
  boardId: string;
  cardId: string;
}

export interface Collab {
  hocuspocus: Hocuspocus<CollabContext>;
  documentStore: DocumentStore;
}

declare module 'fastify' {
  interface FastifyInstance {
    collab: Collab;
  }
}

const cardDocumentName = z
  .string()
  .regex(/^card:/)
  .transform((name) => name.slice('card:'.length))
  .pipe(z.uuid());

export const documentNameOf = (cardId: string) => `card:${cardId}`;

/** Ошибка для Hocuspocus: reason уходит клиенту в permission-denied или при закрытии */
const rejection = (reason: string, code = 4403) =>
  Object.assign(new Error(reason), { reason, code });

// Одинаковый ответ на «карточки нет» и «нет доступа к её доске»: не раскрываем, что карточка есть
const NOT_FOUND_REASON = 'not-found';

const ACCESS_REVOKED = { code: 4403, reason: 'access-revoked' };
const DOCUMENT_DELETED = { code: 4404, reason: 'document-deleted' };

function toUint8Array(data: RawData): Uint8Array {
  if (Array.isArray(data)) return new Uint8Array(Buffer.concat(data));
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
}

/** Hocuspocus работает с Fetch API Request, а Node отдаёт IncomingMessage */
function toWebRequest(request: IncomingMessage): Request {
  const headers = new Headers();
  for (const [name, value] of Object.entries(request.headers)) {
    if (Array.isArray(value)) for (const item of value) headers.append(name, item);
    else if (value !== undefined) headers.set(name, value);
  }
  return new Request(`http://${request.headers.host ?? 'localhost'}${request.url ?? '/'}`, {
    headers,
  });
}

/**
 * Совместное редактирование описаний карточек: Hocuspocus на пути /collab.
 * Документ `card:<cardId>`; доступ у участников доски карточки, viewer только читает.
 * Состояние хранится в CardDocument (Postgres).
 */
async function collabPlugin(app: FastifyInstance, opts: Partial<CollabOptions>): Promise<void> {
  const options = { ...defaultCollabOptions, ...opts };
  const store = options.documentStore ?? new PrismaDocumentStore(app.prisma);

  /** Документы удалённых карточек: их больше нельзя сохранять */
  const deleted = new Set<string>();
  /** Идущие сохранения: дожидаемся их при остановке, пока Prisma ещё открыта */
  const inFlight = new Set<Promise<unknown>>();

  const hocuspocus = new Hocuspocus<CollabContext>({
    name: 'collab',
    quiet: true,
    debounce: options.debounce,
    maxDebounce: options.maxDebounce,
    // Последнее соединение закрылось: сохраняем сразу, не дожидаясь debounce
    unloadImmediately: true,

    async onAuthenticate({ token, documentName, connectionConfig }) {
      const parsed = cardDocumentName.safeParse(documentName);
      if (!parsed.success) throw rejection('invalid-document-name');
      const cardId = parsed.data;

      let userId: string;
      try {
        userId = app.verifyAccessToken(token || null).sub;
      } catch {
        throw rejection('unauthorized', 4401);
      }

      const card = await app.prisma.card.findUnique({
        where: { id: cardId },
        select: {
          column: {
            select: {
              boardId: true,
              board: { select: { members: { where: { userId }, select: { role: true } } } },
            },
          },
        },
      });
      const role: BoardRole | undefined = card?.column.board.members[0]?.role;
      if (!card || !role) throw rejection(NOT_FOUND_REASON);

      connectionConfig.readOnly = role === 'viewer';
      const context: CollabContext = { userId, boardId: card.column.boardId, cardId };
      return context;
    },

    async onLoadDocument({ document, documentName }) {
      const cardId = documentName.slice('card:'.length);
      const state = await store.load(cardId);
      if (state) Y.applyUpdate(document, state);
      return document;
    },

    // Лимит размера: один клиент не может раздуть документ и уронить сервер
    async beforeHandleMessage({ document, update }) {
      const projected = Y.encodeStateAsUpdate(document).byteLength + update.byteLength;
      if (projected > options.maxDocumentBytes) throw rejection('document-too-large', 4413);
    },

    async onStoreDocument({ document, documentName }) {
      if (deleted.has(documentName)) return;
      const cardId = documentName.slice('card:'.length);
      const saving = store.save(cardId, Y.encodeStateAsUpdate(document)).catch((error: unknown) => {
        // Карточку удалили, пока шло сохранение: внешний ключ не даст записать, это нормально
        if (deleted.has(documentName) || isForeignKeyViolation(error)) return;
        app.log.error({ err: error, documentName }, 'failed to store collab document');
      });
      inFlight.add(saving);
      try {
        await saving;
      } finally {
        inFlight.delete(saving);
      }
    },

    async afterUnloadDocument({ documentName }) {
      deleted.delete(documentName);
    },
  });

  /** Соединения коллаб-сервера, подходящие под условие */
  const connections = (match: (connection: Connection<CollabContext>) => boolean) =>
    [...hocuspocus.documents.values()].flatMap((document) =>
      [...document.connections.keys()].filter(match),
    );

  /** Карточку удалили: закрываем её документ и не даём сохранить его снова */
  const deleteDocument = async (cardId: string) => {
    const name = documentNameOf(cardId);
    deleted.add(name);
    const document = hocuspocus.documents.get(name);
    if (document)
      for (const connection of document.connections.keys()) connection.close(DOCUMENT_DELETED);
    // Строку уже удалил каскад; удаляем ещё раз на случай гонки с сохранением
    await store.delete(cardId);
  };

  /** После удаления колонки или доски: закрываем документы карточек, которых больше нет */
  const deleteOrphanedDocuments = async (boardId: string) => {
    const cardIds = [
      ...new Set(connections((c) => c.context.boardId === boardId).map((c) => c.context.cardId)),
    ];
    if (cardIds.length === 0) return;
    const alive = await app.prisma.card.findMany({
      where: { id: { in: cardIds } },
      select: { id: true },
    });
    const aliveIds = new Set(alive.map((card) => card.id));
    await Promise.all(cardIds.filter((id) => !aliveIds.has(id)).map(deleteDocument));
  };

  const onBoardEvent = async (event: BoardEvent) => {
    switch (event.type) {
      case 'members:changed': {
        const { change, member } = event.payload;
        const { boardId } = event.payload;
        // Удалённый теряет доступ; при смене роли права соединения (readOnly) должны
        // совпасть с новой ролью, поэтому закрываем, и клиент переподключится с новыми
        for (const connection of connections(
          (c) =>
            c.context.boardId === boardId &&
            c.context.userId === member.id &&
            (change === 'removed' ||
              (change === 'updated' && c.readOnly !== (member.role === 'viewer'))),
        )) {
          connection.close(ACCESS_REVOKED);
        }
        return;
      }
      case 'card:deleted':
        return deleteDocument(event.payload.cardId);
      case 'column:deleted':
      case 'board:deleted':
        return deleteOrphanedDocuments(event.payload.boardId);
      default:
        return;
    }
  };

  app.realtime.onEvent((event) => {
    onBoardEvent(event).catch((error: unknown) =>
      app.log.error({ err: error, event: event.type }, 'collab: board event handling failed'),
    );
  });

  // ——— WebSocket на пути /collab ———

  const wss = new WebSocketServer({ noServer: true, maxPayload: options.maxMessageBytes });

  // Socket.io слушает upgrade на своём пути и сам отбрасывает чужие соединения,
  // которые никто не принял; мы принимаем только /collab
  const onUpgrade = (request: IncomingMessage, socket: Duplex, head: Buffer) => {
    const { pathname } = new URL(request.url ?? '/', 'http://localhost');
    if (pathname !== COLLAB_PATH) return;

    wss.handleUpgrade(request, socket, head, (ws) => {
      const client = hocuspocus.handleConnection(ws, toWebRequest(request));
      ws.on('message', (data) => {
        // Мусор от клиента не должен уронить процесс: Hocuspocus сам ловит ошибки разбора,
        // а это последняя страховка от синхронного исключения в обработчике
        try {
          client.handleMessage(toUint8Array(data));
        } catch (error) {
          app.log.warn({ err: error }, 'collab: bad message, closing connection');
          ws.close(1003, 'bad-message');
        }
      });
      ws.on('close', (code, reason) => client.handleClose({ code, reason: reason.toString() }));
      ws.on('pong', () => client.touch());
      ws.on('error', (error) => app.log.warn({ err: error }, 'collab: websocket error'));
    });
  };
  app.server.on('upgrade', onUpgrade);

  app.decorate('collab', { hocuspocus, documentStore: store });

  // Сначала закрываем соединения и дожидаемся сохранений, потом Prisma закроется в onClose
  app.addHook('preClose', async () => {
    app.server.off('upgrade', onUpgrade);
    hocuspocus.flushPendingStores();
    hocuspocus.closeConnections();
    for (const ws of wss.clients) ws.terminate();

    const deadline = Date.now() + 5000;
    while ((hocuspocus.getDocumentsCount() > 0 || inFlight.size > 0) && Date.now() < deadline) {
      await Promise.allSettled([...inFlight]);
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    await new Promise<void>((resolve) => wss.close(() => resolve()));
  });
}

function isForeignKeyViolation(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'P2003';
}

export default fp(collabPlugin, {
  name: 'collab',
  dependencies: ['auth', 'prisma', 'realtime'],
});
