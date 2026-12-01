import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import type { BoardDetail, BoardSummary } from '../../api/types';
import { useAuth } from '../../auth/AuthProvider';
import { BOARD_EVENT_NAMES, type BoardEvent, type PresenceUser } from '../../realtime/events';
import { useRealtime } from '../../realtime/RealtimeProvider';
import { useOfflineStore } from '../../offline/OfflineProvider';
import { applyBoardEvent, classifyVersion } from './apply-event';
import { forgetBoard, membersKey } from './members-queries';
import { boardKeys, moveCardKey } from './queries';

/** Состояние страницы /boards, с которым на неё уводят при потере доступа */
export interface BoardsNotice {
  notice: string;
}

/**
 * Подписка на realtime-события доски: join при открытии, leave при уходе,
 * точечное применение событий к кэшу TanStack Query.
 *
 * Пока идёт перетаскивание или в очереди переносов есть незавершённые запросы, события
 * копятся и применяются после: иначе они перемешались бы с оптимистичным состоянием
 * и выдернули бы карточку из-под курсора.
 */
export function useBoardRealtime(boardId: string) {
  const connection = useRealtime();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { client, state } = useAuth();
  const offline = useOfflineStore();
  const meId = state.status === 'authenticated' ? state.user.id : null;

  const [presence, setPresence] = useState<PresenceUser[]>([]);
  const dragging = useRef(false);
  const deferred = useRef<BoardEvent[]>([]);
  /** Самая свежая версия, о которой сообщил сервер (ack join и события) */
  const knownVersion = useRef(0);

  // Обработчики живут в ref: подписки создаются один раз на соединение и доску,
  // а читают всегда свежие meId, navigate и clientId
  const handlers = useRef<{
    handle: (event: BoardEvent) => void;
    flush: () => void;
    lost: (notice: string) => void;
  }>({
    handle: () => undefined,
    flush: () => undefined,
    lost: () => undefined,
  });
  const key = boardKeys.detail(boardId);

  const busy = () =>
    dragging.current || queryClient.isMutating({ mutationKey: moveCardKey(boardId) }) > 0;

  /** До какой версии уже запрошена перезагрузка: не перезагружаемся повторно ради той же цели */
  const reloadTarget = useRef(0);
  /** Перезагрузка, отложенная до конца переноса: иначе ответ затёр бы оптимистичное состояние */
  const reloadDeferred = useRef(false);

  /** Перечитать доску, чтобы получить версию не ниже target (0 — просто перечитать) */
  const reload = (target = 0) => {
    if (target > 0 && reloadTarget.current >= target) return;
    reloadTarget.current = Math.max(reloadTarget.current, target);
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

  handlers.current.handle = (event) => {
    const { payload } = event;
    const own = payload.originClientId === client.clientId;
    knownVersion.current = Math.max(knownVersion.current, payload.version);
    const board = queryClient.getQueryData<BoardDetail>(key);
    const named = (text: string) => (board ? `${text} «${board.title}»` : text);

    // Потеря доступа важнее версии: уходим, даже если доска ещё не загрузилась
    if (event.type === 'board:deleted' && !own) {
      return leaveBoard(`${named('Доску')} удалили.`);
    }
    if (event.type === 'members:changed') {
      void queryClient.invalidateQueries({ queryKey: membersKey(boardId) });
      const { change, member } = event.payload;
      if (change === 'removed' && member.id === meId && !own) {
        return leaveBoard(
          payload.actorId === meId
            ? `${named('Вы покинули доску')} в другой вкладке.`
            : `${named('Вас удалили из доски')}.`,
        );
      }
    }

    if (!board) return;
    const order = classifyVersion(board.version, payload.version);
    if (order === 'stale') return;
    if (order === 'gap') return reload(payload.version);

    // Своё изменение уже в кэше (ответ HTTP или оптимистичное обновление): двигаем только версию
    queryClient.setQueryData<BoardDetail>(
      key,
      own ? { ...board, version: payload.version } : applyBoardEvent(board, event, meId),
    );

    if (own) return;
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
  };

  handlers.current.lost = (notice) => leaveBoard(notice);

  handlers.current.flush = () => {
    if (busy()) return;
    for (const event of deferred.current.splice(0)) handlers.current.handle(event);
    if (reloadDeferred.current) {
      reloadDeferred.current = false;
      void queryClient.invalidateQueries({ queryKey: key });
    }
  };

  useEffect(() => {
    if (!connection) return;
    let active = true;
    knownVersion.current = 0;
    reloadTarget.current = 0;
    reloadDeferred.current = false;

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
      // Доступа нет (удалили, пока были офлайн): страница узнает это из GET и покажет 404
      // Сервер не пускает в комнату: доступа больше нет (например, удалили, пока были офлайн)
      if (!ack.ok) {
        return ack.error.code === 'NOT_FOUND'
          ? handlers.current.lost('У вас больше нет доступа к этой доске.')
          : reload();
      }
      setPresence(ack.presence);
      knownVersion.current = Math.max(knownVersion.current, ack.version);
      const board = queryClient.getQueryData<BoardDetail>(key);
      // Пока были отключены, могли пропустить события
      if (board && board.version < ack.version) reload(ack.version);
    };

    const subscriptions = [
      connection.onConnect(() => void join()),
      ...BOARD_EVENT_NAMES.map((type) =>
        connection.subscribe(type, (payload) => receive({ type, payload } as BoardEvent)),
      ),
      connection.subscribe('presence:update', (update) => {
        if (update.boardId === boardId) setPresence(update.users);
      }),
      // Очередь переносов опустела: применяем отложенное
      queryClient.getMutationCache().subscribe(() => handlers.current.flush()),
      // Доска пришла с сервера старее, чем уже известная версия (события пришли до загрузки)
      queryClient.getQueryCache().subscribe((cacheEvent) => {
        if (cacheEvent.type !== 'updated' || cacheEvent.action.type !== 'success') return;
        const { queryKey } = cacheEvent.query;
        if (JSON.stringify(queryKey) !== JSON.stringify(key)) return;
        const data = cacheEvent.query.state.data as BoardDetail | undefined;
        if (data && data.version < knownVersion.current) reload(knownVersion.current);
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
