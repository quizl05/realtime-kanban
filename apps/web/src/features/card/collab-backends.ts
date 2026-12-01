import { HocuspocusProvider } from '@hocuspocus/provider';
import { IndexeddbPersistence } from 'y-indexeddb';
import type { CollabSettings, CreateCollabProvider, CreatePersistence } from './collab-provider';

// Настоящие реализации: попадают только в ленивый чанк панели карточки

/** Провайдер Hocuspocus; у каждого свой WebSocket, destroy() его закрывает */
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

export const indexedDbPersistence: CreatePersistence = (name, doc) =>
  new IndexeddbPersistence(name, doc);

/** Фабрики из настроек или настоящие */
export function collabBackends(settings: CollabSettings) {
  return {
    createProvider: settings.createProvider ?? hocuspocusProviderFactory(settings.url),
    createPersistence: settings.createPersistence ?? indexedDbPersistence,
  };
}
