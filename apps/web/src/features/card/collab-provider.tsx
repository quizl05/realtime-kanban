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
  /** Сколько локальных изменений ещё не подтвердил сервер */
  unsyncedChanges: { number: number };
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

/**
 * Локальная копия документа в IndexedDB (y-indexeddb): описание открывается без сети,
 * а правки офлайн доживают до подключения.
 */
export interface LocalPersistence {
  /** Локальное состояние загружено в Y.Doc */
  readonly whenSynced: Promise<unknown>;
  /** Удаляет локальную копию (и закрывает её) */
  clearData(): Promise<void>;
  destroy(): Promise<void>;
}

export type CreatePersistence = (name: string, doc: Y.Doc) => LocalPersistence;

/**
 * Настройки совместного редактирования. Настоящие провайдер и персистентность создаются
 * в ленивом чанке панели карточки (collab-backends.ts), чтобы Hocuspocus, Yjs и TipTap
 * не попадали в основной бандл. Тесты подставляют подделки.
 */
export interface CollabSettings {
  /** ws(s)://<хост API>/collab */
  url: string;
  createProvider?: CreateCollabProvider;
  createPersistence?: CreatePersistence;
}

const CollabContext = createContext<CollabSettings | null>(null);

export function CollabSettingsProvider({
  settings,
  children,
}: {
  settings: CollabSettings;
  children: ReactNode;
}) {
  return <CollabContext.Provider value={settings}>{children}</CollabContext.Provider>;
}

export function useCollabSettings(): CollabSettings {
  const settings = useContext(CollabContext);
  if (!settings) throw new Error('useCollabSettings вызван вне CollabSettingsProvider');
  return settings;
}
