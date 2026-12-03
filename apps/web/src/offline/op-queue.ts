import { ApiError } from '../api/client';
import { planRejection, type QueuedOp, type Rejection } from '../features/board/ops';

/** Уведомление об отклонённой операции: висит, пока пользователь его не закроет */
export interface QueueNotice {
  id: string;
  boardId: string;
  text: string;
}

/** То, что лежит в хранилище под ключом op-queue:<userId>. Access-токена здесь нет */
export interface QueueState {
  ops: QueuedOp[];
  notices: QueueNotice[];
}

export interface QueueSnapshot extends QueueState {
  /** Очередь прочитана из хранилища */
  ready: boolean;
  /** Эта вкладка отправляет очередь (держит Web Lock) */
  sender: boolean;
  /** opId операции, запрос которой сейчас в пути */
  inFlight: string | null;
  /** Ждём паузу перед повтором */
  retrying: boolean;
}

/** Где хранится очередь (OfflineStore: IndexedDB, в тестах — Map) */
export interface QueuePersistence {
  load(): Promise<QueueState>;
  save(state: QueueState): Promise<void>;
}

/** Подмножество navigator.locks: в тестах подменяется */
export interface LockManagerLike {
  request<T>(name: string, callback: () => Promise<T>): Promise<T>;
}

/** Канал между вкладками одного пользователя: «очередь изменилась, перечитай» */
export interface QueueChannel {
  post(): void;
  subscribe(listener: () => void): () => void;
  close(): void;
}

/** Итог одной отправки */
export type SendOutcome =
  | { kind: 'ok'; body: unknown }
  /** Сеть, обрыв, 5xx: повторить с тем же opId после паузы */
  | { kind: 'retry' }
  /** 401 после попытки обновить токен: сессия кончилась, отправку останавливаем */
  | { kind: 'stop' }
  /** Сервер отклонил операцию (4xx) */
  | { kind: 'reject'; status: number; code: string | null };

/** Ошибка запроса → что делать с операцией */
export function classifySendError(error: unknown): SendOutcome {
  if (!(error instanceof ApiError)) return { kind: 'retry' };
  if (error.status >= 500) return { kind: 'retry' };
  if (error.status === 401) return { kind: 'stop' };
  return { kind: 'reject', status: error.status, code: error.body?.code ?? null };
}

/** Пауза перед повтором: экспонента от 1 с с потолком 30 с и разбросом в половину */
export const RETRY_BASE_MS = 1000;
export const RETRY_MAX_MS = 30_000;

export function retryDelay(attempt: number, random: () => number): number {
  const ceiling = Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** attempt);
  // Случайный разброс: вкладки и пользователи не бьют в сервер одновременно
  return Math.round(ceiling / 2 + (random() * ceiling) / 2);
}

type Mutation =
  | { type: 'add'; op: QueuedOp }
  | { type: 'remove'; opIds: string[]; notice?: QueueNotice }
  | { type: 'dismiss'; noticeId: string };

/** Изменение состояния; идемпотентно, поэтому его можно наложить на перечитанное хранилище */
function applyMutation(state: QueueState, mutation: Mutation): QueueState {
  switch (mutation.type) {
    case 'add':
      return state.ops.some((op) => op.opId === mutation.op.opId)
        ? state
        : { ...state, ops: [...state.ops, mutation.op] };
    case 'remove': {
      const drop = new Set(mutation.opIds);
      const ops = state.ops.filter((op) => !drop.has(op.opId));
      const { notice } = mutation;
      // Одинаковые уведомления не копятся: такое уже висит — новое не добавляем
      const duplicate =
        notice && state.notices.some((n) => n.boardId === notice.boardId && n.text === notice.text);
      const notices = notice && !duplicate ? [...state.notices, notice] : state.notices;
      return { ops, notices };
    }
    case 'dismiss':
      return { ...state, notices: state.notices.filter((n) => n.id !== mutation.noticeId) };
  }
}

const EMPTY: QueueState = { ops: [], notices: [] };

export interface OpQueueOptions {
  userId: string;
  persistence: QueuePersistence;
  /** Отправить операцию (с X-Op-Id); ошибки разбирает classifySendError */
  send: (op: QueuedOp) => Promise<unknown>;
  /** navigator.locks; без него вкладка считает себя единственной */
  locks?: LockManagerLike | null;
  channel?: QueueChannel | null;
  /** setTimeout для паузы перед повтором; возвращает отмену */
  schedule?: (callback: () => void, ms: number) => () => void;
  random?: () => number;
  /** Сервер применил операцию: ответ — в серверный снимок доски */
  onApplied?: (op: QueuedOp, body: unknown) => void;
  /** Сервер отклонил операцию: что убрано и как синхронизировать доску */
  onRejected?: (op: QueuedOp, rejection: Rejection) => void;
}

const defaultSchedule = (callback: () => void, ms: number) => {
  const timer = setTimeout(callback, ms);
  return () => clearTimeout(timer);
};

/** Взаимное исключение внутри вкладки, если Web Locks нет */
function localLocks(): LockManagerLike {
  const tails = new Map<string, Promise<unknown>>();
  return {
    request(name, callback) {
      const previous = tails.get(name) ?? Promise.resolve();
      const run = previous.then(callback, callback);
      tails.set(
        name,
        run.catch(() => undefined),
      );
      return run;
    },
  };
}

/**
 * Очередь офлайн-операций одного пользователя: единственный источник её состояния.
 *
 * - Состояние: то, что прочитано из хранилища, плюс локальные изменения, которые ещё
 *   пишутся (так интерфейс меняется сразу, без ожидания IndexedDB).
 * - Запись в хранилище — под Web Lock (`<name>:write`): перечитать, наложить изменение,
 *   записать. Вкладки не затирают изменения друг друга; остальные узнают о записи по каналу.
 * - Отправляет одна вкладка на пользователя: та, что держит Web Lock `<name>:sender`.
 *   Закрылась — замок переходит к следующей.
 * - Операции уходят строго по порядку и по одной. Сеть, обрыв, 5xx — повтор той же
 *   операции с тем же opId после растущей паузы; отказ 4xx — planRejection.
 */
export class OpQueue {
  readonly #options: OpQueueOptions;
  readonly #locks: LockManagerLike;
  readonly #name: string;
  readonly #schedule: (callback: () => void, ms: number) => () => void;
  readonly #random: () => number;
  readonly #listeners = new Set<() => void>();

  #stored: QueueState = EMPTY;
  #pending: Mutation[] = [];
  #writes: Promise<unknown> = Promise.resolve();
  #snapshot: QueueSnapshot;
  #ready = false;
  #sender = false;
  #inFlight: string | null = null;
  #retryCancel: (() => void) | null = null;
  #attempt = 0;
  #attemptOpId: string | null = null;
  #pumping = false;
  #canSend = false;
  #stopped = false;
  #destroyed = false;
  #releaseSender: (() => void) | null = null;
  #unsubscribeChannel: (() => void) | null = null;
  #noticeSeq = 0;

  constructor(options: OpQueueOptions) {
    this.#options = options;
    this.#locks = options.locks ?? localLocks();
    this.#name = `kanban:op-queue:${options.userId}`;
    this.#schedule = options.schedule ?? defaultSchedule;
    this.#random = options.random ?? Math.random;
    this.#snapshot = this.#build();
  }

  /** Читает очередь и встаёт в очередь за правом отправлять */
  start(): void {
    this.#unsubscribeChannel =
      this.#options.channel?.subscribe(() => void this.#reload().then(() => this.#pump())) ?? null;
    void this.#reload().then(() => {
      if (this.#destroyed) return;
      this.#ready = true;
      this.#emit();
      void this.#locks.request(
        `${this.#name}:sender`,
        () =>
          new Promise<void>((release) => {
            if (this.#destroyed) return release();
            this.#releaseSender = release;
            this.#sender = true;
            this.#emit();
            // Стала отправителем: забираем то, что накопили другие вкладки
            void this.#reload().then(() => this.#pump());
          }),
      );
    });
  }

  destroy(): void {
    this.#destroyed = true;
    this.#retryCancel?.();
    this.#retryCancel = null;
    this.#unsubscribeChannel?.();
    this.#releaseSender?.();
    this.#listeners.clear();
  }

  // ——— подписка (useSyncExternalStore) ———

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  getSnapshot = (): QueueSnapshot => this.#snapshot;

  #build(): QueueSnapshot {
    const state = this.#pending.reduce(applyMutation, this.#stored);
    return {
      ...state,
      ready: this.#ready,
      sender: this.#sender,
      inFlight: this.#inFlight,
      retrying: this.#retryCancel !== null,
    };
  }

  #emit() {
    this.#snapshot = this.#build();
    for (const listener of this.#listeners) listener();
  }

  // ——— состояние и хранилище ———

  #newNoticeId = () => `${Date.now().toString(36)}-${(this.#noticeSeq += 1)}`;

  #reload(): Promise<void> {
    const run = this.#writes.then(async () => {
      const state = await this.#options.persistence.load();
      if (this.#destroyed) return;
      this.#stored = state;
      this.#emit();
    });
    this.#writes = run.catch(() => undefined);
    return run;
  }

  /** Сразу в интерфейс, затем под замком в хранилище */
  #mutate(mutation: Mutation): Promise<void> {
    this.#pending.push(mutation);
    this.#emit();
    const run = this.#writes.then(() =>
      this.#locks.request(`${this.#name}:write`, async () => {
        const current = await this.#options.persistence.load();
        const next = applyMutation(current, mutation);
        if (!this.#destroyed) await this.#options.persistence.save(next);
        return next;
      }),
    );
    this.#writes = run
      .then(
        (next) => {
          this.#stored = next;
        },
        () => undefined,
      )
      .finally(() => {
        this.#pending = this.#pending.filter((m) => m !== mutation);
        if (this.#destroyed) return;
        this.#emit();
        this.#options.channel?.post();
      });
    return this.#writes as Promise<void>;
  }

  /** Поставить операцию в очередь (оптимистично она видна сразу) */
  enqueue(op: QueuedOp): void {
    void this.#mutate({ type: 'add', op });
    void this.#pump();
  }

  dismissNotice(noticeId: string): void {
    void this.#mutate({ type: 'dismiss', noticeId });
  }

  /** Дождаться, пока все изменения запишутся (тесты, выход) */
  flushWrites(): Promise<void> {
    return this.#writes.then(() => undefined);
  }

  // ——— отправка ———

  /** Есть ли соединение: без него отправка стоит */
  setCanSend(value: boolean): void {
    this.#canSend = value;
    if (value) this.kick();
  }

  /** Сеть вернулась или сокет переподключился: повторяем сразу, не дожидаясь паузы */
  kick(): void {
    this.#stopped = false;
    if (this.#retryCancel) {
      this.#retryCancel();
      this.#retryCancel = null;
      this.#emit();
    }
    void this.#pump();
  }

  async #pump(): Promise<void> {
    if (this.#pumping || !this.#sender || !this.#ready) return;
    this.#pumping = true;
    try {
      while (!this.#destroyed && this.#canSend && !this.#stopped && !this.#retryCancel) {
        const op = this.#snapshot.ops[0];
        if (!op) break;
        if (this.#attemptOpId !== op.opId) {
          this.#attemptOpId = op.opId;
          this.#attempt = 0;
        }

        this.#inFlight = op.opId;
        this.#emit();
        let outcome: SendOutcome;
        try {
          outcome = { kind: 'ok', body: await this.#options.send(op) };
        } catch (error) {
          outcome = classifySendError(error);
        }
        this.#inFlight = null;
        if (this.#destroyed) return;

        if (outcome.kind === 'ok') {
          this.#options.onApplied?.(op, outcome.body);
          await this.#mutate({ type: 'remove', opIds: [op.opId] });
        } else if (outcome.kind === 'reject') {
          const rejection = planRejection(this.#snapshot.ops, op, outcome.code);
          this.#options.onRejected?.(op, rejection);
          await this.#mutate({
            type: 'remove',
            opIds: rejection.drop,
            notice: { id: this.#newNoticeId(), boardId: op.boardId, text: rejection.notice },
          });
        } else if (outcome.kind === 'stop') {
          this.#stopped = true;
          this.#emit();
        } else {
          // Та же операция, тот же opId: сервер не применит её второй раз
          const delay = retryDelay(this.#attempt, this.#random);
          this.#attempt += 1;
          this.#retryCancel = this.#schedule(() => {
            this.#retryCancel = null;
            this.#emit();
            void this.#pump();
          }, delay);
          this.#emit();
        }
      }
    } finally {
      this.#pumping = false;
      if (!this.#destroyed) this.#emit();
    }
  }
}

/** BroadcastChannel между вкладками; null, если его нет */
export function broadcastChannel(userId: string): QueueChannel | null {
  if (typeof BroadcastChannel === 'undefined') return null;
  const channel = new BroadcastChannel(`kanban:op-queue:${userId}`);
  return {
    post: () => channel.postMessage('changed'),
    subscribe(listener) {
      const handler = () => listener();
      channel.addEventListener('message', handler);
      return () => channel.removeEventListener('message', handler);
    },
    close: () => channel.close(),
  };
}

/** navigator.locks, если браузер их поддерживает */
export function browserLocks(): LockManagerLike | null {
  if (typeof navigator === 'undefined' || !('locks' in navigator) || !navigator.locks) return null;
  const { locks } = navigator;
  return { request: (name, callback) => locks.request(name, callback) };
}
