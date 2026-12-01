import { io } from 'socket.io-client';
import type { ApiClient } from '../api/client';
import type { JoinAck, ServerEventMap } from './events';

export type ConnectionStatus = 'connecting' | 'connected' | 'reconnecting';

/**
 * Realtime-соединение с API. Интерфейс отделяет приложение от socket.io-client:
 * в тестах вместо сокета подставляется управляемая подделка.
 */
export interface RealtimeConnection {
  status(): ConnectionStatus;
  onStatusChange(listener: (status: ConnectionStatus) => void): () => void;
  /** Вызывается при каждом подключении и переподключении: комнаты на сервере надо занять заново */
  onConnect(listener: () => void): () => void;
  subscribe<E extends keyof ServerEventMap>(
    event: E,
    listener: (payload: ServerEventMap[E]) => void,
  ): () => void;
  joinBoard(boardId: string): Promise<JoinAck>;
  leaveBoard(boardId: string): void;
  close(): void;
}

export type CreateConnection = (client: ApiClient) => RealtimeConnection;

const JOIN_TIMEOUT_MS = 10_000;

/** Реализация на socket.io-client */
export function createSocketConnection(url: string, client: ApiClient): RealtimeConnection {
  const socket = io(url, {
    autoConnect: false,
    withCredentials: true,
    // Функция вызывается перед каждой попыткой подключения, включая переподключения,
    // поэтому в handshake всегда уходит свежий токен из памяти ApiClient
    auth: (cb) => cb({ token: client.getAccessToken() }),
  });

  let status: ConnectionStatus = 'connecting';
  const statusListeners = new Set<(status: ConnectionStatus) => void>();
  const setStatus = (next: ConnectionStatus) => {
    if (next === status) return;
    status = next;
    for (const listener of statusListeners) listener(next);
  };

  /** Сколько раз подряд сервер отверг токен; сбрасывается при успешном подключении */
  let rejectedTokens = 0;

  socket.on('connect', () => {
    rejectedTokens = 0;
    setStatus('connected');
  });
  socket.on('disconnect', () => setStatus('reconnecting'));
  socket.on('connect_error', (error) => {
    setStatus('reconnecting');
    // Ошибку из middleware сервера socket.io сам не повторяет. Скорее всего, access-токен
    // истёк: обновляем сессию (общий refresh с HTTP-запросами) и подключаемся снова.
    if (error.message !== 'Unauthorized' || socket.active || rejectedTokens >= 1) return;
    rejectedTokens += 1;
    client.refreshSession().then(
      (session) => {
        if (session) socket.connect();
      },
      () => undefined,
    );
  });

  socket.connect();

  return {
    status: () => status,
    onStatusChange(listener) {
      statusListeners.add(listener);
      return () => statusListeners.delete(listener);
    },
    onConnect(listener) {
      socket.on('connect', listener);
      return () => socket.off('connect', listener);
    },
    subscribe(event, listener) {
      // Имя события как string: зарезервированные события socket.io (connect и т. п.) сюда не попадают
      const name: string = event;
      const handler = (payload: ServerEventMap[typeof event]) => listener(payload);
      socket.on(name, handler);
      return () => socket.off(name, handler);
    },
    async joinBoard(boardId) {
      return (await socket
        .timeout(JOIN_TIMEOUT_MS)
        .emitWithAck('board:join', { boardId })) as JoinAck;
    },
    leaveBoard(boardId) {
      if (socket.connected) socket.emit('board:leave', { boardId });
    },
    close() {
      statusListeners.clear();
      socket.disconnect();
    },
  };
}
