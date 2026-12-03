import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import * as boardsApi from '../../api/boards';
import { ApiError } from '../../api/client';
import type { BoardDetail, BoardSummary } from '../../api/types';
import { useAuth } from '../../auth/AuthProvider';
import { useOfflineStore } from '../../offline/OfflineProvider';
import { useOpQueue } from '../../offline/OpQueueProvider';
import { BOARD_EVENT_NAMES, type BoardEvent, type PresenceUser } from '../../realtime/events';
import { useRealtime } from '../../realtime/RealtimeProvider';
import { applyBoardEvent, classifyVersion } from './apply-event';
import { forgetBoard, membersKey } from './members-queries';
import { boardKeys } from './queries';

/** Состояние страницы /boards, с которым на неё уводят при потере доступа */
export interface BoardsNotice {
  notice: string;
}

interface Handlers {
  /** Изменение (событие или строка дельты) → снимок; 'gap' — пропущены версии */
  apply: (event: BoardEvent) => 'applied' | 'stale' | 'gap' | 'none';
  flush: () => void;
  requestCatchUp: () => void;
  lost: (notice: string) => void;
}

/**
 * Realtime и догон доски: join при открытии, leave при уходе, изменения — в серверный снимок
 * доски в кэше TanStack Query строго по порядку версий.
 *
 * - Пока карточку тащат, очередь операций доски не пуста или идёт догон, события копятся
 *   и применяются после: так они не перемешиваются с отправкой очереди.
 * - Догон: когда очередь доски опустела (и после разрыва версий или переподключения) —
 *   GET /boards/:boardId/changes?since=<версия снимка>, страницами, пока hasMore.
 *   410 RESYNC_REQUIRED или расхождение версий — доска перечитывается целиком.
 * - Изменения применяются идемпотентно (создание с существующим id заменяет, удаление
 *   отсутствующего ничего не делает), поэтому свои изменения, уже учтённые по ответу
 *   REST, ничего не дублируют, а версия снимка остаётся точной.
 */
export function useBoardRealtime(boardId: string) {
  const connection = useRealtime();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { client, state } = useAuth();
  const offline = useOfflineStore();
  const queue = useOpQueue();
  const meId = state.status === 'authenticated' ? state.user.id : null;

  const [presence, setPresence] = useState<PresenceUser[]>([]);
  const dragging = useRef(false);
  const deferred = useRef<BoardEvent[]>([]);
  /** Самая свежая версия, о которой сообщил сервер (ack join и события) */
  const knownVersion = useRef(0);
  const catchingUp = useRef(false);
  /** Догон нужен, но сейчас занято (очередь, перетаскивание): запустится, как освободится */
  const catchUpWanted = useRef(false);
  /** Полная перезагрузка, отложенная до конца отправки очереди и перетаскивания */
  const reloadDeferred = useRef(false);
  /**
   * До какой версии уже пытались догнать после загрузки доски: если сервер отдал доску старее
   * известной версии, догоняем один раз, а не по кругу (перезагрузка → снова старая → …)
   */
  const resyncTarget = useRef(0);
  const mounted = useRef(true);

  const queueRef = useRef(queue);
  queueRef.current = queue;
  const key = boardKeys.detail(boardId);

  const queuedOps = () =>
    queueRef.current?.getSnapshot().ops.filter((op) => op.boardId === boardId).length ?? 0;
  const busy = () => dragging.current || queuedOps() > 0 || catchingUp.current;

  /** Перечитать доску целиком (после отправки очереди и перетаскивания) */
  const reload = () => {
    if (busy()) {
      reloadDeferred.current = true;
      return;
    }
    void queryClient.invalidateQueries({ queryKey: key });
  };

  const leaveBoard = (notice: string) => {
    const location: BoardsNotice = { notice };
    void Promise.resolve(navigate('/boards', { replace: true, state: location })).then(() => {
      forgetBoard(queryClient, boardId);
      // Офлайн-копии описаний карточек этой доски больше не нужны
      if (meId) void offline.forgetBoardDocs(meId, boardId);
      queryClient.setQueryData<BoardSummary[]>(boardKeys.list(), (boards) =>
        boards?.filter((b) => b.id !== boardId),
      );
    });
  };

  // Обработчики живут в ref: подписки создаются один раз на соединение и доску,
  // а читают всегда свежие meId, navigate и clientId
  const handlers = useRef<Handlers>({
    apply: () => 'none',
    flush: () => undefined,
    requestCatchUp: () => undefined,
    lost: () => undefined,
  });

  handlers.current.apply = (event) => {
    const { payload } = event;
    const own = payload.originClientId === client.clientId;
    knownVersion.current = Math.max(knownVersion.current, payload.version);
    const board = queryClient.getQueryData<BoardDetail>(key);
    const named = (text: string) => (board ? `${text} «${board.title}»` : text);

    // Потеря доступа важнее версии: уходим, даже если доска ещё не загрузилась
    if (event.type === 'board:deleted' && !own) {
      leaveBoard(`${named('Доску')} удалили.`);
      return 'none';
    }
    if (event.type === 'members:changed') {
      void queryClient.invalidateQueries({ queryKey: membersKey(boardId) });
      const { change, member } = event.payload;
      if (change === 'removed' && member.id === meId && !own) {
        leaveBoard(
          payload.actorId === meId
            ? `${named('Вы покинули доску')} в другой вкладке.`
            : `${named('Вас удалили из доски')}.`,
        );
        return 'none';
      }
    }

    if (!board) return 'none';
    const order = classifyVersion(board.version, payload.version);
    if (order !== 'apply') return order;

    // Своё изменение тоже применяем: оно идемпотентно (по ответу REST уже в снимке),
    // а без него более раннее чужое изменение той же сущности осталось бы последним
    queryClient.setQueryData<BoardDetail>(key, applyBoardEvent(board, event, meId));

    if (event.type === 'board:updated') {
      const { title: newTitle } = event.payload.board;
      queryClient.setQueryData<BoardSummary[]>(boardKeys.list(), (boards) =>
        boards?.map((b) => (b.id === boardId ? { ...b, title: newTitle } : b)),
      );
    }
    if (event.type === 'members:changed' && event.payload.member.id === meId) {
      const { role } = event.payload.member;
      queryClient.setQueryData<BoardSummary[]>(boardKeys.list(), (boards) =>
        boards?.map((b) => (b.id === boardId ? { ...b, role } : b)),
      );
    }
    return 'applied';
  };

  const runCatchUp = async () => {
    catchingUp.current = true;
    const fullReload = () => {
      // Перечитанная доска не должна снова запускать догон к той же версии
      resyncTarget.current = Math.max(resyncTarget.current, knownVersion.current);
      void queryClient.invalidateQueries({ queryKey: key });
    };
    try {
      for (;;) {
        const board = queryClient.getQueryData<BoardDetail>(key);
        if (!board) return;
        const delta = await boardsApi.getChanges(client, boardId, board.version);
        if (!mounted.current) return;
        for (const change of delta.changes) {
          const result = handlers.current.apply({
            type: change.type,
            payload: change.payload,
          } as unknown as BoardEvent);
          // Версии в дельте не подряд: верить снимку нельзя
          if (result === 'gap') return fullReload();
        }
        if (delta.hasMore) continue;
        const after = queryClient.getQueryData<BoardDetail>(key);
        if (after && after.version !== delta.currentVersion) fullReload();
        return;
      }
    } catch (error) {
      if (error instanceof ApiError) {
        // Журнал уже не покрывает промежуток: перечитываем доску целиком
        if (error.status === 410 || error.body?.code === 'RESYNC_REQUIRED') fullReload();
        // Доступа нет: GET доски ответит 404, и страница покажет это
        else if (error.status === 404) fullReload();
      }
      // Сеть: догоним при следующем подключении или опустевшей очереди
    } finally {
      catchingUp.current = false;
      handlers.current.flush();
    }
  };

  handlers.current.requestCatchUp = () => {
    catchUpWanted.current = true;
    handlers.current.flush();
  };

  handlers.current.lost = (notice) => leaveBoard(notice);

  handlers.current.flush = () => {
    if (busy()) return;
    // Сначала догон по дельте, потом события, пришедшие за это время
    if (catchUpWanted.current) {
      catchUpWanted.current = false;
      void runCatchUp();
      return;
    }
    for (const event of deferred.current.splice(0)) {
      if (handlers.current.apply(event) === 'gap') {
        catchUpWanted.current = true;
        // Остальные события догон покроет сам
        deferred.current = [];
        return handlers.current.flush();
      }
    }
    if (reloadDeferred.current) {
      reloadDeferred.current = false;
      reload();
    }
  };

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // Очередь доски опустела (операции отправлены или отклонены): догоняем сервер
  useEffect(() => {
    if (!queue) return;
    let previous = queuedOps();
    return queue.subscribe(() => {
      const current = queuedOps();
      const drained = previous > 0 && current === 0;
      previous = current;
      if (drained) handlers.current.requestCatchUp();
      else handlers.current.flush();
    });
    // queuedOps читает queue и boardId через ref и замыкание этого эффекта
  }, [queue, boardId]);

  useEffect(() => {
    if (!connection) return;
    let active = true;
    knownVersion.current = 0;
    reloadDeferred.current = false;
    resyncTarget.current = 0;

    const receive = (event: BoardEvent) => {
      if (event.payload.boardId !== boardId) return;
      // Всегда через очередь: так события применяются строго по порядку прихода
      deferred.current.push(event);
      handlers.current.flush();
    };

    const join = async () => {
      let ack;
      try {
        ack = await connection.joinBoard(boardId);
      } catch {
        return; // таймаут: при следующем подключении попробуем снова
      }
      if (!active) return;
      // Сервер не пускает в комнату: доступа больше нет (например, удалили, пока были офлайн)
      if (!ack.ok) {
        return ack.error.code === 'NOT_FOUND'
          ? handlers.current.lost('У вас больше нет доступа к этой доске.')
          : reload();
      }
      setPresence(ack.presence);
      knownVersion.current = Math.max(knownVersion.current, ack.version);
      const board = queryClient.getQueryData<BoardDetail>(key);
      // Пока были отключены, могли пропустить изменения: догоняем по дельте
      if (board && board.version < ack.version) handlers.current.requestCatchUp();
    };

    const subscriptions = [
      connection.onConnect(() => void join()),
      ...BOARD_EVENT_NAMES.map((type) =>
        connection.subscribe(type, (payload) => receive({ type, payload } as BoardEvent)),
      ),
      connection.subscribe('presence:update', (update) => {
        if (update.boardId === boardId) setPresence(update.users);
      }),
      // Доска пришла с сервера старее, чем уже известная версия (события пришли до загрузки)
      queryClient.getQueryCache().subscribe((cacheEvent) => {
        if (cacheEvent.type !== 'updated' || cacheEvent.action.type !== 'success') return;
        // Свои записи в кэш (события, дельта, ответы очереди) — не загрузка с сервера
        if (cacheEvent.action.manual) return;
        const { queryKey } = cacheEvent.query;
        if (JSON.stringify(queryKey) !== JSON.stringify(key)) return;
        const data = cacheEvent.query.state.data as BoardDetail | undefined;
        if (!data || data.version >= knownVersion.current) return;
        if (resyncTarget.current >= knownVersion.current) return;
        resyncTarget.current = knownVersion.current;
        handlers.current.requestCatchUp();
      }),
    ];
    if (connection.status() === 'connected') void join();

    return () => {
      active = false;
      for (const unsubscribe of subscriptions) unsubscribe();
      deferred.current = [];
      connection.leaveBoard(boardId);
      setPresence([]);
    };
    // key и обработчики выводятся из boardId или живут в ref
  }, [connection, boardId, queryClient]);

  /** BoardCanvas сообщает о начале и конце перетаскивания */
  const setDragging = useCallback((value: boolean) => {
    dragging.current = value;
    // Отпускание сначала ставит перенос в очередь, поэтому проверяем её на следующем тике
    if (!value) setTimeout(() => handlers.current.flush(), 0);
  }, []);

  return { presence, setDragging };
}
