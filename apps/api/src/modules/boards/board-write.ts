import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { Prisma } from '../../generated/prisma/client.js';
import { HttpError } from '../../lib/http-error.js';
import { isUniqueViolation } from '../../lib/prisma-errors.js';
import type { BoardEvent, BoardEventName } from '../../realtime/events.js';
import { clientIdOf } from '../../realtime/realtime.plugin.js';
import { type ChangeData, recordChange } from './board-changes.js';
import { bumpVersion } from './board-version.js';

/** Кто пишет: пользователь, его вкладка (X-Client-Id) и id операции (X-Op-Id) */
export interface WriteActor {
  userId: string;
  originClientId: string | null;
  /** null — запрос без X-Op-Id: повтор применится ещё раз, как раньше */
  opId: string | null;
}

/** Ответ записи: статус и тело (null для 204) */
export interface WriteResponse<T> {
  status: number;
  body: T;
}

export interface WriteOutcome<T> extends WriteResponse<T> {
  /** Ответ взят из уже применённой операции: изменения, версии и события не было */
  replayed: boolean;
}

export interface BoardWriteScope {
  tx: Prisma.TransactionClient;
  /** Новая версия доски (её выдал bumpVersion) */
  version: number;
  /** Записать изменение в журнал; событие уйдёт в комнату доски после коммита */
  record<E extends BoardEventName>(type: E, data: ChangeData<E>): Promise<void>;
}

const opIdHeader = z.uuid();

/** X-Op-Id запроса: UUID или null без заголовка; не UUID — 400 INVALID_OP_ID */
export function opIdOf(request: FastifyRequest): string | null {
  const value = request.headers['x-op-id'];
  if (value === undefined) return null;
  const parsed = opIdHeader.safeParse(typeof value === 'string' ? value.trim() : value);
  if (!parsed.success) throw new HttpError(400, 'X-Op-Id must be a UUID', 'INVALID_OP_ID');
  return parsed.data.toLowerCase();
}

/** Автор записи с X-Op-Id (маршруты досок, колонок, карточек и переноса) */
export function idempotentActor(request: FastifyRequest): WriteActor {
  return { userId: request.user.sub, originClientId: clientIdOf(request), opId: opIdOf(request) };
}

/** Автор записи без идемпотентности (участники): X-Op-Id не учитывается */
export function plainActor(request: FastifyRequest): WriteActor {
  return { userId: request.user.sub, originClientId: clientIdOf(request), opId: null };
}

/**
 * Запись уже применена (повтор того же X-Op-Id или создание с уже существующим клиентским id).
 * Бросается внутри транзакции: она откатывается вместе с увеличением версии,
 * а клиент получает этот ответ.
 */
export class AlreadyApplied extends Error {
  constructor(readonly response: WriteResponse<unknown>) {
    super('Operation already applied');
    this.name = 'AlreadyApplied';
  }
}

/** Операция с этим X-Op-Id уже записана в AppliedOperation */
class StoredOperation extends Error {
  constructor(readonly operation: AppliedOperationRow) {
    super('Operation already applied');
    this.name = 'StoredOperation';
  }
}

/** Параллельный запрос успел записать тот же X-Op-Id (нарушение уникального индекса) */
class OperationTaken extends Error {
  constructor() {
    super('Operation id is taken');
    this.name = 'OperationTaken';
  }
}

interface AppliedOperationRow {
  boardId: string;
  status: number;
  responseBody: Prisma.JsonValue;
}

const opIdConflict = () =>
  new HttpError(409, 'X-Op-Id was already used for another board', 'OP_ID_CONFLICT');

type Db = Prisma.TransactionClient | FastifyInstance['prisma'];

const findOperation = (db: Db, userId: string, opId: string) =>
  db.appliedOperation.findUnique({
    where: { userId_opId: { userId, opId } },
    select: { boardId: true, status: true, responseBody: true },
  });

/** Ответ сохранённой операции; X-Op-Id от другой доски — 409 OP_ID_CONFLICT */
function storedResponse(
  operation: AppliedOperationRow,
  boardId: string | null,
): WriteResponse<unknown> {
  if (boardId !== null && operation.boardId !== boardId) throw opIdConflict();
  return { status: operation.status, body: operation.responseBody };
}

async function saveOperation(
  tx: Prisma.TransactionClient,
  actor: WriteActor & { opId: string },
  boardId: string,
  response: WriteResponse<unknown>,
) {
  try {
    await tx.appliedOperation.create({
      data: {
        userId: actor.userId,
        opId: actor.opId,
        boardId,
        status: response.status,
        responseBody:
          response.body === null || response.body === undefined
            ? Prisma.DbNull
            : (response.body as Prisma.InputJsonValue),
      },
    });
  } catch (error) {
    // Ждали на уникальном индексе параллельную транзакцию с тем же X-Op-Id, и она закоммитилась
    throw isUniqueViolation(error) ? new OperationTaken() : error;
  }
}

interface TransactionResult<T> {
  response: WriteResponse<T>;
  /** Доска, к которой относится операция (для созданной доски известна только после записи) */
  boardId: string;
  events: BoardEvent[];
}

/**
 * Общая часть всех записей: транзакция, запись X-Op-Id в той же транзакции, рассылка событий
 * только после коммита и разбор повторов. Откат транзакции (любая ошибка) не оставляет
 * ни строки журнала, ни AppliedOperation, ни события.
 */
async function runTransaction<T>(
  app: FastifyInstance,
  actor: WriteActor,
  /** Доска из URL; null при создании доски */
  boardId: string | null,
  work: (tx: Prisma.TransactionClient) => Promise<TransactionResult<T>>,
): Promise<WriteOutcome<T>> {
  try {
    const { response, events } = await app.prisma.$transaction(async (tx) => {
      const result = await work(tx);
      if (actor.opId !== null) {
        await saveOperation(tx, { ...actor, opId: actor.opId }, result.boardId, result.response);
      }
      return result;
    });
    for (const event of events) app.realtime.publish(event);
    return { ...response, replayed: false };
  } catch (error) {
    // Сохранённые ответы — тела этого же маршрута, записанные нами же
    if (error instanceof AlreadyApplied) {
      return { ...(error.response as WriteResponse<T>), replayed: true };
    }
    if (error instanceof StoredOperation) {
      return { ...(storedResponse(error.operation, boardId) as WriteResponse<T>), replayed: true };
    }
    if (error instanceof OperationTaken && actor.opId !== null) {
      const operation = await findOperation(app.prisma, actor.userId, actor.opId);
      if (operation) {
        return { ...(storedResponse(operation, boardId) as WriteResponse<T>), replayed: true };
      }
    }
    throw error;
  }
}

async function assertNotApplied(tx: Prisma.TransactionClient, actor: WriteActor) {
  if (actor.opId === null) return;
  const operation = await findOperation(tx, actor.userId, actor.opId);
  if (operation) throw new StoredOperation(operation);
}

/**
 * Любая запись в существующую доску: доска, колонки, карточки, перенос, участники.
 *
 * 1. bumpVersion первой командой: версия +1 и блокировка строки доски до коммита,
 *    поэтому записи одной доски идут по очереди;
 * 2. X-Op-Id уже применён (в том числе параллельным запросом, который держал блокировку) —
 *    откат и сохранённый ответ с тем же статусом;
 * 3. work делает запись и ровно один раз вызывает record (recordChange с той же версией);
 * 4. AppliedOperation в той же транзакции;
 * 5. после коммита событие уходит в комнату доски.
 */
export function runBoardWrite<T>(
  app: FastifyInstance,
  actor: WriteActor,
  boardId: string,
  work: (scope: BoardWriteScope) => Promise<WriteResponse<T>>,
): Promise<WriteOutcome<T>> {
  return runTransaction(app, actor, boardId, async (tx) => {
    const version = await bumpVersion(tx, boardId);
    await assertNotApplied(tx, actor);

    const events: BoardEvent[] = [];
    const meta = { boardId, version, actorId: actor.userId, originClientId: actor.originClientId };
    const response = await work({
      tx,
      version,
      record: async (type, data) => {
        if (events.length > 0) throw new Error('A board write records exactly one change');
        events.push(await recordChange(tx, meta, type, data));
      },
    });
    // Версия без строки журнала — дыра в дельте: так записывать нельзя
    if (events.length !== 1) {
      throw new Error(`Board write recorded ${events.length} changes instead of one`);
    }
    return { response, boardId, events };
  });
}

/**
 * Создание доски: версии и журнала ещё нет (доска начинается с версии 0, в комнате никого),
 * но X-Op-Id работает так же. Гонку двух одинаковых запросов решает уникальный индекс
 * (userId, opId): второй ждёт коммита первого, откатывается и получает его ответ.
 */
export function runBoardCreate<T>(
  app: FastifyInstance,
  actor: WriteActor,
  work: (tx: Prisma.TransactionClient) => Promise<{ response: WriteResponse<T>; boardId: string }>,
): Promise<WriteOutcome<T>> {
  return runTransaction(app, actor, null, async (tx) => {
    await assertNotApplied(tx, actor);
    const { response, boardId } = await work(tx);
    return { response, boardId, events: [] };
  });
}

/** Отправляет итог записи; повтор помечается заголовком X-Op-Replayed */
export function sendOutcome(reply: FastifyReply, outcome: WriteOutcome<unknown>) {
  if (outcome.replayed) void reply.header('x-op-replayed', 'true');
  void reply.status(outcome.status);
  return outcome.body === null || outcome.body === undefined
    ? reply.send()
    : reply.send(outcome.body);
}

/**
 * preHandler перед проверкой роли: операция с этим X-Op-Id уже применена — сразу отдаём
 * сохранённый ответ. Так повтор после потери прав или удаления доски получает исходный
 * результат, а не 403/404 (за этот ответ клиент уже заплатил записью в журнале).
 * Гонку с параллельным первым запросом закрывает повторная проверка под блокировкой
 * в runBoardWrite.
 */
export async function replayAppliedOperation(request: FastifyRequest, reply: FastifyReply) {
  const opId = opIdOf(request);
  if (opId === null) return;
  const operation = await findOperation(request.server.prisma, request.user.sub, opId);
  if (!operation) return;
  const { boardId } = z.object({ boardId: z.uuid().optional() }).parse(request.params);
  const response = storedResponse(operation, boardId ?? null);
  return sendOutcome(reply, { ...response, replayed: true });
}
