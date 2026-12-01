import { HocuspocusProvider } from '@hocuspocus/provider';
import { createContext, type ReactNode, useContext } from 'react';
import type * as Y from 'yjs';

/** Часть Awareness из y-protocols, которой пользуется приложение */
export interface AwarenessLike {
  readonly clientID: number;
  getStates(): Map<number, Record<string, unknown>>;
  setLocalStateField(field: string, value: unknown): void;
  on(event: 'change', listener: () => void): void;
  off(event: 'change', listener: () => void): void;
}

export interface CollabProviderEvents {
  /** Состояние WebSocket */
  status: { status: 'connecting' | 'connected' | 'disconnected' };
  synced: { state: boolean };
  authenticated: { scope: 'read-write' | 'readonly' };
  /** Сервер отказал: unauthorized, not-found, invalid-document-name… */
  authenticationFailed: { reason: string };
  /** Сервер закрыл соединение с документом: access-revoked, document-deleted… */
  close: { event: { code: number; reason: string } };
}

/**
 * Часть HocuspocusProvider, которой пользуется приложение. В тестах вместо него
 * подставляется подделка, сам Hocuspocus и сокеты не нужны.
 */
export interface CollabProvider {
  readonly awareness: AwarenessLike | null;
  on<E extends keyof CollabProviderEvents>(
    event: E,
    listener: (payload: CollabProviderEvents[E]) => void,
  ): void;
  /** Отправить токен заново (после обновления сессии или когда сервер закрыл соединение) */
  sendToken(): Promise<void>;
  startSync(): void;
  destroy(): void;
}

export interface CollabProviderConfig {
  /** Имя документа, card:<cardId> */
  name: string;
  document: Y.Doc;
  /** Вызывается при каждой авторизации: так в handshake всегда свежий токен из памяти */
  token: () => string;
}

export type CreateCollabProvider = (config: CollabProviderConfig) => CollabProvider;

/** ws(s)://<хост API>/collab: тот же хост и порт, что и у API */
export function collabUrl(apiUrl: string): string {
  const url = new URL(apiUrl);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  url.pathname = '/collab';
  url.search = '';
  url.hash = '';
  return url.toString();
}

/** Настоящий провайдер Hocuspocus; у каждого свой WebSocket, destroy() его закрывает */
export function hocuspocusProviderFactory(url: string): CreateCollabProvider {
  return ({ name, document, token }) => {
    const provider = new HocuspocusProvider({ url, name, document, token });
    return {
      get awareness() {
        return provider.awareness;
      },
      on: (event, listener) => {
        provider.on(event, listener);
      },
      sendToken: () => provider.sendToken(),
      startSync: () => provider.startSync(),
      destroy: () => provider.destroy(),
    };
  };
}

const CollabContext = createContext<CreateCollabProvider | null>(null);

export function CollabProviderFactory({
  create,
  children,
}: {
  create: CreateCollabProvider;
  children: ReactNode;
}) {
  return <CollabContext.Provider value={create}>{children}</CollabContext.Provider>;
}

export function useCreateCollabProvider(): CreateCollabProvider {
  const create = useContext(CollabContext);
  if (!create) throw new Error('useCreateCollabProvider вызван вне CollabProviderFactory');
  return create;
}
