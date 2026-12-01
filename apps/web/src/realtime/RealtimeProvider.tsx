import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useState,
  useSyncExternalStore,
} from 'react';
import { useAuth } from '../auth/AuthProvider';
import type { ConnectionStatus, CreateConnection, RealtimeConnection } from './connection';

const RealtimeContext = createContext<RealtimeConnection | null>(null);

interface RealtimeProviderProps {
  createConnection: CreateConnection;
  children: ReactNode;
}

/** Держит одно realtime-соединение, пока пользователь вошёл; при выходе закрывает его */
export function RealtimeProvider({ createConnection, children }: RealtimeProviderProps) {
  const { state, client } = useAuth();
  // Без подтверждённой сессии (режим «только офлайн») токена нет, подключаться не с чем
  const authenticated = state.status === 'authenticated' && !state.offlineOnly;
  const [connection, setConnection] = useState<RealtimeConnection | null>(null);

  useEffect(() => {
    if (!authenticated) return;
    const created = createConnection(client);
    setConnection(created);
    return () => {
      created.close();
      setConnection(null);
    };
  }, [authenticated, client, createConnection]);

  return <RealtimeContext.Provider value={connection}>{children}</RealtimeContext.Provider>;
}

/** Текущее соединение; null, пока пользователь не вошёл */
export function useRealtime(): RealtimeConnection | null {
  return useContext(RealtimeContext);
}

const noop = () => () => undefined;

export function useConnectionStatus(): ConnectionStatus {
  const connection = useRealtime();
  const subscribe = useCallback(
    (notify: () => void) => (connection ? connection.onStatusChange(notify) : noop()),
    [connection],
  );
  return useSyncExternalStore(subscribe, () => connection?.status() ?? 'connecting');
}
