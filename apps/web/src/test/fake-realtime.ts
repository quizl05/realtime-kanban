import { act } from '@testing-library/react';
import type { ConnectionStatus, RealtimeConnection } from '../realtime/connection';
import type { JoinAck, ServerEventMap } from '../realtime/events';

type Listener = (payload: never) => void;

/** TanStack Query оповещает подписчиков через setTimeout(0): ждём его внутри act */
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

/**
 * Управляемая подделка realtime-соединения. По умолчанию не подключена и ничего не делает,
 * поэтому тесты, которым realtime не нужен, его не замечают.
 */
export function createFakeRealtime() {
  let status: ConnectionStatus = 'connecting';
  const statusListeners = new Set<(status: ConnectionStatus) => void>();
  const connectListeners = new Set<() => void>();
  const listeners = new Map<string, Set<Listener>>();
  const joins: string[] = [];
  const leaves: string[] = [];
  let ack: (boardId: string) => JoinAck = () => ({ ok: true, version: 0, presence: [] });

  const setStatus = (next: ConnectionStatus) => {
    status = next;
    for (const listener of statusListeners) listener(next);
  };

  const connection: RealtimeConnection = {
    status: () => status,
    onStatusChange(listener) {
      statusListeners.add(listener);
      return () => statusListeners.delete(listener);
    },
    onConnect(listener) {
      connectListeners.add(listener);
      return () => connectListeners.delete(listener);
    },
    subscribe(event, listener) {
      const set = listeners.get(event) ?? new Set<Listener>();
      listeners.set(event, set);
      set.add(listener as Listener);
      return () => set.delete(listener as Listener);
    },
    async joinBoard(boardId) {
      joins.push(boardId);
      return ack(boardId);
    },
    leaveBoard(boardId) {
      leaves.push(boardId);
    },
    close: () => setStatus('connecting'),
  };

  return {
    create: () => connection,
    joins,
    leaves,
    setAck(next: (boardId: string) => JoinAck) {
      ack = next;
    },
    /** Подключение (и переподключение): хуки заново заходят в комнаты */
    async connect() {
      await act(async () => {
        setStatus('connected');
        for (const listener of connectListeners) listener();
        await tick();
      });
    },
    async disconnect() {
      await act(async () => setStatus('reconnecting'));
    },
    /** Событие от сервера */
    async emit<E extends keyof ServerEventMap>(event: E, payload: ServerEventMap[E]) {
      await act(async () => {
        for (const listener of listeners.get(event) ?? [])
          (listener as (p: ServerEventMap[E]) => void)(payload);
        await tick();
      });
    },
  };
}

export type FakeRealtime = ReturnType<typeof createFakeRealtime>;
