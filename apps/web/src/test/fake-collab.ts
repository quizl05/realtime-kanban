import { act } from '@testing-library/react';
import { type Mock, vi } from 'vitest';
import { Awareness, applyAwarenessUpdate, encodeAwarenessUpdate } from 'y-protocols/awareness';
import * as Y from 'yjs';
import type {
  CollabProvider,
  CollabProviderConfig,
  CollabProviderEvents,
  CreateCollabProvider,
} from '../features/card/collab-provider';

type Listener = (payload: never) => void;

/**
 * Подделка HocuspocusProvider: настоящие Y.Doc и Awareness (их ждут TipTap и курсоры),
 * но без сети. События сервера тест выдаёт сам.
 */
export class FakeCollabProvider implements CollabProvider {
  readonly awareness: Awareness;
  readonly document: Y.Doc;
  readonly name: string;
  readonly token: () => string;
  destroyed = false;
  readonly sendToken: Mock<() => Promise<void>> = vi.fn(async () => {
    this.sentTokens.push(this.token());
  });
  readonly startSync: Mock<() => void> = vi.fn();
  /** Токены, которые провайдер отправил на сервер (при подключении и повторно) */
  readonly sentTokens: string[] = [];
  readonly #listeners = new Map<string, Set<Listener>>();

  constructor(config: CollabProviderConfig) {
    this.document = config.document;
    this.name = config.name;
    this.token = config.token;
    this.awareness = new Awareness(config.document);
  }

  on<E extends keyof CollabProviderEvents>(
    event: E,
    listener: (payload: CollabProviderEvents[E]) => void,
  ) {
    const set = this.#listeners.get(event) ?? new Set<Listener>();
    this.#listeners.set(event, set);
    set.add(listener as Listener);
  }

  destroy() {
    this.destroyed = true;
    this.#listeners.clear();
    this.awareness.destroy();
  }

  /** Событие от сервера; ждём уведомления React внутри act */
  async emit<E extends keyof CollabProviderEvents>(event: E, payload: CollabProviderEvents[E]) {
    await act(async () => {
      for (const listener of this.#listeners.get(event) ?? []) {
        (listener as (p: CollabProviderEvents[E]) => void)(payload);
      }
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }

  /** Обычное успешное подключение: сокет открыт, авторизация прошла, документ синхронизирован */
  async connect(scope: 'read-write' | 'readonly' = 'read-write') {
    this.sentTokens.push(this.token());
    await this.emit('status', { status: 'connected' });
    await this.emit('authenticated', { scope });
    await this.emit('synced', { state: true });
  }

  /** Ещё один клиент (вкладка) пользователя открыл этот документ */
  async addRemoteClient(user: { id: string; name: string; color: string }) {
    const remote = new Awareness(new Y.Doc());
    remote.setLocalStateField('user', user);
    await act(async () => {
      applyAwarenessUpdate(
        this.awareness,
        encodeAwarenessUpdate(remote, [remote.clientID]),
        'remote',
      );
    });
    remote.destroy();
  }
}

export function createFakeCollab() {
  const providers: FakeCollabProvider[] = [];
  const create: CreateCollabProvider = (config) => {
    const provider = new FakeCollabProvider(config);
    providers.push(provider);
    return provider;
  };
  return {
    create,
    providers,
    /** Провайдеры, которые ещё не уничтожены: открытые соединения */
    alive: () => providers.filter((p) => !p.destroyed),
    last: () => {
      const provider = providers.at(-1);
      if (!provider) throw new Error('провайдер ещё не создан');
      return provider;
    },
  };
}

export type FakeCollab = ReturnType<typeof createFakeCollab>;
