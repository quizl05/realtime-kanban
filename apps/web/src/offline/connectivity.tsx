import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useMemo,
  useState,
  useSyncExternalStore,
} from 'react';
import { useAuth } from '../auth/AuthProvider';
import type { ConnectionStatus } from '../realtime/connection';
import { useConnectionStatus } from '../realtime/RealtimeProvider';

/** Подсказка на кнопках, которые пишут через REST напрямую (доски, участники), пока соединения нет */
export const OFFLINE_WRITE_HINT = 'Нет соединения, изменения станут доступны после подключения';

function subscribeOnline(notify: () => void) {
  window.addEventListener('online', notify);
  window.addEventListener('offline', notify);
  return () => {
    window.removeEventListener('online', notify);
    window.removeEventListener('offline', notify);
  };
}

/** Состояние сети по браузеру: navigator.onLine и события online/offline */
export function useOnlineStatus(): boolean {
  return useSyncExternalStore(subscribeOnline, () => navigator.onLine);
}

/** Статус открытой карточки (Hocuspocus), null — карточка не открыта */
export type CardConnection = 'connecting' | 'connected' | 'reconnecting' | 'error' | null;

export type Connectivity = 'connecting' | 'synced' | 'offline' | 'reconnecting';

export interface ConnectivityInput {
  /** navigator.onLine */
  online: boolean;
  /** Вход подтверждён только данными с устройства: сервер ещё не отвечал */
  offlineOnly: boolean;
  /** Socket.io-соединение */
  socket: ConnectionStatus;
  /** Провайдер открытой карточки */
  card: CardConnection;
}

/**
 * Итоговый статус из трёх источников. Браузер бывает «онлайн» без доступа к API,
 * поэтому одного navigator.onLine мало: потерянный сокет тоже значит «до API не достучаться».
 *
 * canWrite — единственный флаг, по которому отключаются прямые записи через REST: доски
 * и участники. Колонки и карточки пишутся через офлайн-очередь и от него не зависят.
 */
export function deriveConnectivity({ online, offlineOnly, socket, card }: ConnectivityInput) {
  if (!online || offlineOnly) return { status: 'offline' as const, canWrite: false };
  // Сокет был и пропал (или не подключается): API, скорее всего, недоступен
  if (socket === 'reconnecting') return { status: 'reconnecting' as const, canWrite: false };
  // Сокет в порядке, но коллаб-сервер карточки переподключается
  if (card === 'reconnecting') return { status: 'reconnecting' as const, canWrite: true };
  if (socket === 'connecting') return { status: 'connecting' as const, canWrite: true };
  return { status: 'synced' as const, canWrite: true };
}

interface ConnectivityValue {
  status: Connectivity;
  canWrite: boolean;
  online: boolean;
  /** Панель карточки сообщает статус своего провайдера */
  setCardStatus: (status: CardConnection) => void;
}

const ConnectivityContext = createContext<ConnectivityValue>({
  status: 'synced',
  canWrite: true,
  online: true,
  setCardStatus: () => undefined,
});

/** Один статус соединения на всё приложение */
export function ConnectivityProvider({ children }: { children: ReactNode }) {
  const online = useOnlineStatus();
  const socket = useConnectionStatus();
  const { state } = useAuth();
  const offlineOnly = state.status === 'authenticated' && state.offlineOnly;
  const [card, setCard] = useState<CardConnection>(null);
  const setCardStatus = useCallback((status: CardConnection) => setCard(status), []);

  const value = useMemo(() => {
    const { status, canWrite } = deriveConnectivity({ online, offlineOnly, socket, card });
    return { status, canWrite, online, setCardStatus };
  }, [online, offlineOnly, socket, card, setCardStatus]);

  return <ConnectivityContext.Provider value={value}>{children}</ConnectivityContext.Provider>;
}

export function useConnectivity(): ConnectivityValue {
  return useContext(ConnectivityContext);
}

/** Можно ли сейчас писать через REST напрямую (доски, участники); если нет — почему */
export function useWriteAccess(): { canWrite: boolean; hint: string | null } {
  const { canWrite } = useConnectivity();
  return { canWrite, hint: canWrite ? null : OFFLINE_WRITE_HINT };
}
