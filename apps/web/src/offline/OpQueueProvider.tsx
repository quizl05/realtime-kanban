import { useQueryClient } from '@tanstack/react-query';
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from 'react';
import type { BoardDetail } from '../api/types';
import { useAuth } from '../auth/AuthProvider';
import { applyOpResult, type QueuedOp, sendOp } from '../features/board/ops';
import { useRealtime } from '../realtime/RealtimeProvider';
import { useOnlineStatus } from './connectivity';
import {
  browserLocks,
  broadcastChannel,
  type LockManagerLike,
  OpQueue,
  type QueueChannel,
  type QueueSnapshot,
} from './op-queue';
import { useOfflineStore } from './OfflineProvider';

/** Чем подменить окружение очереди (тесты): замки, канал между вкладками, часы, случайность */
export interface OpQueueSettings {
  locks?: LockManagerLike | null;
  channel?: (userId: string) => QueueChannel | null;
  schedule?: (callback: () => void, ms: number) => () => void;
  random?: () => number;
}

const QueueContext = createContext<OpQueue | null>(null);

// Ключ доски повторён здесь, чтобы не тянуть в провайдер весь модуль запросов
const boardKey = (boardId: string) => ['boards', 'detail', boardId] as const;

/**
 * Очередь офлайн-операций текущего пользователя (одна на вкладку). Живёт, пока пользователь
 * вошёл, в том числе в режиме «только офлайн»; отправляет, когда есть сеть и подтверждённая
 * сессия, и сразу повторяет при событии online и переподключении сокета.
 */
export function OpQueueProvider({
  settings = {},
  children,
}: {
  settings?: OpQueueSettings;
  children: ReactNode;
}) {
  const { state, client } = useAuth();
  const store = useOfflineStore();
  const queryClient = useQueryClient();
  const connection = useRealtime();
  const online = useOnlineStatus();
  const userId = state.status === 'authenticated' ? state.user.id : null;
  const offlineOnly = state.status === 'authenticated' && state.offlineOnly;
  const [queue, setQueue] = useState<OpQueue | null>(null);
  const { locks, channel, schedule, random } = settings;

  useEffect(() => {
    if (!userId) return;
    store.activateUser(userId);
    const created = new OpQueue({
      userId,
      persistence: store.queuePersistence(userId),
      send: (op) => sendOp(client, op),
      locks: locks === undefined ? browserLocks() : locks,
      channel: channel ? channel(userId) : broadcastChannel(userId),
      ...(schedule ? { schedule } : {}),
      ...(random ? { random } : {}),
      onApplied: (op: QueuedOp, body: unknown) => {
        queryClient.setQueryData<BoardDetail>(boardKey(op.boardId), (board) =>
          board ? applyOpResult(board, op, body) : board,
        );
      },
      onRejected: (op, rejection) => {
        // Прав больше нет: доску перечитываем целиком (роль и всё состояние)
        if (rejection.resync === 'reload') {
          void queryClient.invalidateQueries({ queryKey: boardKey(op.boardId) });
        }
      },
    });
    created.start();
    setQueue(created);
    return () => {
      created.destroy();
      setQueue(null);
    };
  }, [userId, store, client, queryClient, locks, channel, schedule, random]);

  // Без сети и без подтверждённой сессии отправка стоит
  useEffect(() => {
    queue?.setCanSend(online && !offlineOnly);
  }, [queue, online, offlineOnly]);

  // Сокет восстановился: API снова доступен, повторяем не дожидаясь паузы
  useEffect(() => {
    if (!queue || !connection) return;
    return connection.onConnect(() => queue.kick());
  }, [queue, connection]);

  return <QueueContext.Provider value={queue}>{children}</QueueContext.Provider>;
}

export function useOpQueue(): OpQueue | null {
  return useContext(QueueContext);
}

const EMPTY_SNAPSHOT: QueueSnapshot = {
  ops: [],
  notices: [],
  ready: false,
  sender: false,
  inFlight: null,
  retrying: false,
};
const noSubscribe = () => () => undefined;

/** Состояние очереди: операции, уведомления, идёт ли отправка */
export function useQueueSnapshot(): QueueSnapshot {
  const queue = useOpQueue();
  return useSyncExternalStore(
    queue?.subscribe ?? noSubscribe,
    queue?.getSnapshot ?? (() => EMPTY_SNAPSHOT),
  );
}

/** Неотправленные операции доски (стабильная ссылка, пока они не меняются) */
export function useBoardOps(boardId: string): QueuedOp[] {
  const { ops } = useQueueSnapshot();
  return useMemo(() => ops.filter((op) => op.boardId === boardId), [ops, boardId]);
}
