import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError, createApiClient } from '../api/client';
import type { BoardDetail } from '../api/types';
import { applyBoardEvent } from '../features/board/apply-event';
import {
  applyOpResult,
  applyOps,
  GENERIC_REJECTION,
  LOST_EDIT_ACCESS,
  MOVE_CONFLICT,
  type NewOp,
  planRejection,
  type QueuedOp,
  sendOp,
} from '../features/board/ops';
import { API_URL, createFakeFetch, deferred, json } from '../test/fake-api';
import { boardDetail, ids } from '../test/fake-boards';
import { createChannelHub, createFakeLocks, createManualScheduler } from '../test/fake-tabs';
import { OfflineStore, opQueueKey } from './offline-store';
import { OpQueue, type OpQueueOptions, RETRY_MAX_MS, retryDelay } from './op-queue';
import { memoryStorage } from './storage';

const USER = 'user-1';
const OTHER_BOARD = '55555555-5555-4555-8555-555555555555';

let seq = 0;
/** Операция очереди с понятным opId: op-1, op-2… */
function op(newOp: NewOp, boardId: string = ids.board): QueuedOp {
  seq += 1;
  return { ...newOp, opId: `op-${seq}`, boardId, createdAt: seq } as QueuedOp;
}

const createCard = (cardId: string, title: string, columnId = ids.todo) =>
  op({ type: 'card:create', params: { cardId, columnId, title }, subject: title });
const renameCard = (cardId: string, title: string, subject = title) =>
  op({ type: 'card:rename', params: { cardId, title }, subject });
const moveCard = (cardId: string, columnId: string, subject = 'Карточка') =>
  op({
    type: 'card:move',
    params: { cardId, columnId, afterCardId: null, beforeCardId: null },
    subject,
  });
const deleteCard = (cardId: string, subject = 'Карточка') =>
  op({ type: 'card:delete', params: { cardId }, subject });
const renameColumn = (columnId: string, title: string) =>
  op({ type: 'column:rename', params: { columnId, title }, subject: title });

const rejected = (status: number, code?: string) =>
  new ApiError(status, {
    statusCode: status,
    error: 'Error',
    message: 'rejected',
    path: '/',
    timestamp: '',
    ...(code ? { code } : {}),
  });

const queues: OpQueue[] = [];
afterEach(() => {
  for (const queue of queues.splice(0)) queue.destroy();
  seq = 0;
});

/** Очередь «вкладки» поверх общего хранилища; send по умолчанию сразу отвечает успехом */
function createQueue(
  storage = memoryStorage(),
  overrides: Partial<OpQueueOptions> = {},
  { canSend = true } = {},
) {
  const store = new OfflineStore({
    storage: storage.storage,
    deleteDatabase: async () => undefined,
  });
  const sent: QueuedOp[] = [];
  const send = vi.fn(async (queued: QueuedOp) => {
    sent.push(queued);
    return {};
  });
  const queue = new OpQueue({
    userId: USER,
    persistence: store.queuePersistence(USER),
    send,
    locks: null,
    random: () => 0.5,
    ...overrides,
  });
  queues.push(queue);
  queue.start();
  queue.setCanSend(canSend);
  const ops = () => queue.getSnapshot().ops.map((o) => o.opId);
  const stored = () => storage.data.get(opQueueKey(USER));
  return { queue, storage, send: overrides.send ?? send, sent, ops, stored };
}

describe('очередь операций: порядок и повторы', () => {
  it('отправляет строго по порядку и по одной: следующая — только после ответа на предыдущую', async () => {
    const first = deferred<unknown>();
    const calls: string[] = [];
    const { queue, ops } = createQueue(undefined, {
      send: vi.fn(async (queued: QueuedOp) => {
        calls.push(queued.opId);
        if (queued.opId === 'op-1') return first.promise;
        return {};
      }),
    });
    await vi.waitFor(() => expect(queue.getSnapshot().sender).toBe(true));

    queue.enqueue(createCard('c-1', 'Первая'));
    queue.enqueue(moveCard('c-1', ids.doing));
    queue.enqueue(renameCard('c-1', 'Переименована'));

    await vi.waitFor(() => expect(calls).toEqual(['op-1']));
    // Ответа на первую нет — вторая не уходит
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(calls).toEqual(['op-1']);
    expect(queue.getSnapshot().inFlight).toBe('op-1');

    first.resolve({});
    await vi.waitFor(() => expect(calls).toEqual(['op-1', 'op-2', 'op-3']));
    await vi.waitFor(() => expect(ops()).toEqual([]));
  });

  it('после сетевой ошибки и после 5xx повторяет ту же операцию с тем же opId, с растущей паузой', async () => {
    const clock = createManualScheduler();
    const failures: unknown[] = [new TypeError('Failed to fetch'), rejected(503), rejected(500)];
    const calls: string[] = [];
    const { queue, ops } = createQueue(undefined, {
      schedule: clock.schedule,
      send: vi.fn(async (queued: QueuedOp) => {
        calls.push(queued.opId);
        const failure = failures.shift();
        if (failure) throw failure;
        return {};
      }),
    });
    queue.enqueue(createCard('c-1', 'Карточка'));
    queue.enqueue(renameCard('c-1', 'Потом'));

    await vi.waitFor(() => expect(clock.pending()).toBe(1));
    expect(queue.getSnapshot().retrying).toBe(true);
    clock.runNext();
    await vi.waitFor(() => expect(clock.delays()).toHaveLength(2));
    clock.runNext();
    await vi.waitFor(() => expect(clock.delays()).toHaveLength(3));
    clock.runNext();

    await vi.waitFor(() => expect(ops()).toEqual([]));
    // Одна и та же операция (тот же X-Op-Id), операция не потерялась и не обогнана
    expect(calls).toEqual(['op-1', 'op-1', 'op-1', 'op-1', 'op-2']);
    // Экспонента с разбросом: random = 0.5 → три четверти потолка 1 с, 2 с, 4 с
    expect(clock.delays()).toEqual([750, 1500, 3000]);
  });

  it('пауза растёт до потолка и не превышает его; разброс случайный', () => {
    expect(retryDelay(0, () => 0)).toBe(500);
    expect(retryDelay(0, () => 1)).toBe(1000);
    expect(retryDelay(3, () => 0.5)).toBe(6000);
    for (const attempt of [5, 10, 30]) {
      expect(retryDelay(attempt, () => 1)).toBe(RETRY_MAX_MS);
      expect(retryDelay(attempt, () => 0)).toBe(RETRY_MAX_MS / 2);
    }
  });

  it('без соединения стоит; сеть вернулась (или сокет переподключился) — повтор сразу, без паузы', async () => {
    const clock = createManualScheduler();
    let fail = true;
    const { queue, send, ops } = createQueue(
      undefined,
      {
        schedule: clock.schedule,
        send: vi.fn(async () => {
          if (fail) throw new TypeError('Failed to fetch');
          return {};
        }),
      },
      { canSend: false },
    );
    queue.enqueue(createCard('c-1', 'Офлайн'));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(send).not.toHaveBeenCalled();
    expect(ops()).toEqual(['op-1']);

    queue.setCanSend(true);
    await vi.waitFor(() => expect(clock.pending()).toBe(1));

    // Переподключение: не ждём паузу
    fail = false;
    queue.kick();
    await vi.waitFor(() => expect(ops()).toEqual([]));
    expect(clock.pending()).toBe(0);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('401 (сессию не обновить) останавливает отправку, операция остаётся', async () => {
    const { queue, send, ops } = createQueue(undefined, {
      send: vi.fn(async () => {
        throw rejected(401);
      }),
    });
    queue.enqueue(createCard('c-1', 'Карточка'));
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(send).toHaveBeenCalledTimes(1);
    expect(ops()).toEqual(['op-1']);
  });
});

describe('очередь операций: хранение и вкладки', () => {
  it('переживает перезагрузку: операции и уведомления читаются из хранилища и отправляются', async () => {
    const storage = memoryStorage();
    const offline = createQueue(storage, {}, { canSend: false });
    offline.queue.enqueue(createCard('c-1', 'Сохранить'));
    offline.queue.enqueue(renameCard('c-1', 'И это'));
    await offline.queue.flushWrites();
    expect(JSON.parse(offline.stored() ?? '{}').ops.map((o: QueuedOp) => o.opId)).toEqual([
      'op-1',
      'op-2',
    ]);
    offline.queue.destroy();

    // «Перезагрузка»: новая очередь на том же хранилище
    const reloaded = createQueue(storage);
    await vi.waitFor(() => expect(reloaded.sent.map((o) => o.opId)).toEqual(['op-1', 'op-2']));
    await vi.waitFor(() => expect(reloaded.stored()).toBeUndefined());
  });

  it('одна вкладка-отправитель: вторая только ставит операции, после закрытия первой отправляет она', async () => {
    const storage = memoryStorage();
    const locks = createFakeLocks();
    const hub = createChannelHub();
    const tabA = createQueue(storage, { locks, channel: hub() }, { canSend: false });
    const tabB = createQueue(storage, { locks, channel: hub() }, { canSend: false });
    await vi.waitFor(() => expect(tabA.queue.getSnapshot().sender).toBe(true));
    expect(tabB.queue.getSnapshot().sender).toBe(false);

    tabB.queue.enqueue(createCard('c-1', 'Из вкладки B'));
    await tabB.queue.flushWrites();
    // Вкладка A узнала об операции через канал и видит её
    await vi.waitFor(() => expect(tabA.ops()).toEqual(['op-1']));

    tabA.queue.setCanSend(true);
    tabB.queue.setCanSend(true);
    await vi.waitFor(() => expect(tabA.sent.map((o) => o.opId)).toEqual(['op-1']));
    await vi.waitFor(() => expect(tabB.ops()).toEqual([]));
    expect(tabB.send).not.toHaveBeenCalled();

    // Первая вкладка закрылась: замок переходит ко второй, и она отправляет новое
    tabA.queue.destroy();
    await vi.waitFor(() => expect(tabB.queue.getSnapshot().sender).toBe(true));
    tabB.queue.enqueue(renameCard('c-1', 'Отправит B'));
    await vi.waitFor(() => expect(tabB.sent.map((o) => o.opId)).toEqual(['op-2']));
    expect(tabA.send).toHaveBeenCalledTimes(1);
  });

  it('в хранилище нет access-токена: только операции и уведомления', async () => {
    const { queue, stored } = createQueue(undefined, {}, { canSend: false });
    queue.enqueue(createCard('c-1', 'Карточка'));
    await queue.flushWrites();
    expect(Object.keys(JSON.parse(stored() ?? '{}'))).toEqual(['ops', 'notices']);
    expect(stored()).not.toMatch(/token|authorization|bearer/i);
  });
});

describe('отказы сервера', () => {
  async function rejectHead(
    code: string | undefined,
    status: number,
    build: () => QueuedOp[],
    { keepOthers = true } = {},
  ) {
    let first = true;
    const onRejected = vi.fn();
    const { queue, ops, send } = createQueue(
      undefined,
      {
        onRejected,
        send: vi.fn(async () => {
          if (first) {
            first = false;
            throw rejected(status, code);
          }
          return {};
        }),
      },
      { canSend: false },
    );
    const all = build();
    for (const queued of all) queue.enqueue(queued);
    queue.setCanSend(true);
    await vi.waitFor(() => expect(onRejected).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(queue.getSnapshot().inFlight).toBeNull());
    return { queue, ops, send, onRejected, all, keepOthers };
  }

  /** opId всех попыток отправки по порядку */
  const sentIds = (send: unknown) =>
    (send as { mock: { calls: [QueuedOp][] } }).mock.calls.map(([queued]) => queued.opId);

  it('CARD_NOT_FOUND: убирается операция и все следующие операции этой карточки', async () => {
    const { queue, send } = await rejectHead('CARD_NOT_FOUND', 404, () => [
      renameCard(ids.auth, 'Новое', 'Авторизация'),
      moveCard(ids.auth, ids.doing, 'Авторизация'),
      renameCard(ids.crud, 'Чужая жива'),
      deleteCard(ids.auth, 'Авторизация'),
    ]);
    await vi.waitFor(() => expect(sentIds(send)).toEqual(['op-1', 'op-3']));
    expect(queue.getSnapshot().notices.map((n) => n.text)).toEqual([
      'Изменения карточки «Авторизация» не сохранены: карточку уже удалили.',
    ]);
  });

  it('ID_CONFLICT при создании: убираются и перенос, и переименование этой карточки', async () => {
    const { queue, send } = await rejectHead('ID_CONFLICT', 409, () => [
      createCard('c-new', 'Новая'),
      moveCard('c-new', ids.doing, 'Новая'),
      renameCard('c-new', 'Новая 2', 'Новая'),
      renameCard(ids.auth, 'Независимая'),
    ]);
    await vi.waitFor(() => expect(sentIds(send)).toEqual(['op-1', 'op-4']));
    expect(queue.getSnapshot().notices.map((n) => n.text)).toEqual([
      'Карточку «Новая» не удалось создать: такой идентификатор уже занят.',
    ]);
  });

  it('COLUMN_NOT_FOUND: колонку удалили — карточки, создаваемые в ней, и всё с ними тоже уходят', async () => {
    const { queue, send } = await rejectHead('COLUMN_NOT_FOUND', 404, () => [
      renameColumn(ids.doing, 'Готово'),
      createCard('c-in-doing', 'В удалённой колонке', ids.doing),
      renameCard('c-in-doing', 'Переименована', 'В удалённой колонке'),
      moveCard(ids.auth, ids.doing, 'Авторизация'),
      createCard('c-in-todo', 'В живой колонке'),
    ]);
    await vi.waitFor(() => expect(sentIds(send)).toEqual(['op-1', 'op-5']));
    expect(queue.getSnapshot().notices.map((n) => n.text)).toEqual([
      'Изменения колонки «Готово» не сохранены: колонку уже удалили.',
    ]);
  });

  it('INSUFFICIENT_ROLE: все операции доски убираются (другой доски — нет), доска перечитывается', async () => {
    const { queue, send, onRejected } = await rejectHead('INSUFFICIENT_ROLE', 403, () => [
      renameCard(ids.auth, 'а'),
      createCard('c-1', 'б'),
      op(
        { type: 'card:rename', params: { cardId: 'x', title: 'другая доска' }, subject: 'x' },
        OTHER_BOARD,
      ),
      deleteCard(ids.crud),
    ]);
    await vi.waitFor(() => expect(sentIds(send)).toEqual(['op-1', 'op-3']));
    expect(queue.getSnapshot().notices.map((n) => n.text)).toEqual([LOST_EDIT_ACCESS]);
    expect(onRejected.mock.calls[0]?.[1]).toMatchObject({ resync: 'reload' });
  });

  it('POSITION_CONFLICT при переносе: убирается только перенос, доска догоняется', async () => {
    const { queue, send, onRejected } = await rejectHead('POSITION_CONFLICT', 409, () => [
      moveCard(ids.auth, ids.doing, 'Авторизация'),
      renameCard(ids.auth, 'Переименование остаётся'),
    ]);
    await vi.waitFor(() => expect(sentIds(send)).toEqual(['op-1', 'op-2']));
    expect(queue.getSnapshot().notices.map((n) => n.text)).toEqual([MOVE_CONFLICT]);
    expect(onRejected.mock.calls[0]?.[1]).toMatchObject({ resync: 'catch-up' });
  });

  it('любая другая 4xx: операция убирается с общим уведомлением, очередь не застревает', async () => {
    const { queue, send } = await rejectHead('VALIDATION_FAILED', 400, () => [
      renameCard(ids.auth, ''),
      renameCard(ids.crud, 'Следующая'),
    ]);
    await vi.waitFor(() => expect(sentIds(send)).toEqual(['op-1', 'op-2']));
    expect(queue.getSnapshot().notices.map((n) => n.text)).toEqual([GENERIC_REJECTION]);
  });

  it('уведомления не копятся дублями и висят, пока их не закроют', async () => {
    const { queue } = createQueue(
      undefined,
      {
        send: vi.fn(async () => {
          throw rejected(409, 'POSITION_CONFLICT');
        }),
      },
      { canSend: false },
    );
    queue.enqueue(moveCard(ids.auth, ids.doing));
    queue.enqueue(moveCard(ids.crud, ids.doing));
    queue.setCanSend(true);
    await vi.waitFor(() => expect(queue.getSnapshot().ops).toEqual([]));
    await queue.flushWrites();
    const { notices } = queue.getSnapshot();
    expect(notices.map((n) => n.text)).toEqual([MOVE_CONFLICT]);

    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(queue.getSnapshot().notices).toHaveLength(1);
    queue.dismissNotice(notices[0]?.id ?? '');
    await vi.waitFor(() => expect(queue.getSnapshot().notices).toEqual([]));
  });

  it('planRejection без кода (тело не JSON) — общий отказ', () => {
    const failed = renameCard(ids.auth, 'x');
    expect(planRejection([failed], failed, null)).toEqual({
      drop: [failed.opId],
      notice: GENERIC_REJECTION,
      resync: 'catch-up',
    });
  });
});

describe('оптимистичное применение и идемпотентность', () => {
  const titles = (board: BoardDetail) =>
    board.columns.map((c) => c.cards.map((card) => card.title));

  it('операции поверх снимка: создание, перенос, переименование, удаление; снимок не меняется', () => {
    const server = boardDetail();
    const ops = [
      createCard('c-new', 'Новая'),
      moveCard('c-new', ids.doing, 'Новая'),
      renameCard('c-new', 'Новая 2'),
      deleteCard(ids.crud),
    ];
    const view = applyOps(server, ops);
    expect(titles(view)).toEqual([['Авторизация'], ['Новая 2']]);
    expect(view.version).toBe(5);
    expect(titles(server)).toEqual([['Авторизация', 'CRUD досок'], []]);
    // Повторное применение ничего не меняет
    expect(applyOps(view, ops)).toEqual(view);
  });

  it('ответ сервера идёт в снимок без смены версии; то же изменение из дельты не дублирует', () => {
    const created = { id: 'c-new', columnId: ids.doing, title: 'Новая', position: 'a0' };
    const withResult = applyOpResult(
      boardDetail(),
      createCard('c-new', 'Новая', ids.doing),
      created,
    );
    expect(withResult.version).toBe(5);
    expect(titles(withResult)).toEqual([['Авторизация', 'CRUD досок'], ['Новая']]);

    const meta = { boardId: ids.board, actorId: USER, originClientId: 'this-tab' };
    // Создание с уже существующим id заменяет
    const replayed = applyBoardEvent(
      withResult,
      { type: 'card:created', payload: { ...meta, version: 6, card: created } },
      USER,
    );
    expect(titles(replayed)).toEqual([['Авторизация', 'CRUD досок'], ['Новая']]);
    expect(replayed.version).toBe(6);
    // Удаление отсутствующего ничего не делает
    const deletedTwice = applyBoardEvent(
      replayed,
      { type: 'card:deleted', payload: { ...meta, version: 7, cardId: 'missing' } },
      USER,
    );
    expect(titles(deletedTwice)).toEqual(titles(replayed));
  });
});

describe('запрос операции', () => {
  it('уходит с X-Op-Id = opId операции и с id создаваемой карточки в теле', async () => {
    const api = createFakeFetch(() => json(201, {}));
    const client = createApiClient({ baseUrl: API_URL, fetch: api.fetch, clientId: 'tab' });
    const queued = createCard('c-1', 'Карточка');

    await sendOp(client, queued);
    await sendOp(client, queued);

    expect(api.requests.map((r) => r.headers.get('x-op-id'))).toEqual([queued.opId, queued.opId]);
    expect(api.requests[0]).toMatchObject({
      method: 'POST',
      path: `/boards/${ids.board}/columns/${ids.todo}/cards`,
      body: { id: 'c-1', title: 'Карточка' },
    });
  });
});
