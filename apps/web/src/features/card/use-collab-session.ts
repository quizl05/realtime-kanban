import { useEffect, useMemo, useRef, useState } from 'react';
import * as Y from 'yjs';
import { useAuth } from '../../auth/AuthProvider';
import { ydocName } from '../../offline/offline-store';
import { useOfflineStore } from '../../offline/OfflineProvider';
import { avatarColor } from '../board/presence';
import { collabBackends } from './collab-backends';
import { type CollabProvider, type LocalPersistence, useCollabSettings } from './collab-provider';

export type CollabStatus = 'connecting' | 'connected' | 'reconnecting' | 'error';

export interface CollabSession {
  doc: Y.Doc;
  provider: CollabProvider;
}

/** Что публикуется в awareness: по этим данным рисуются курсоры и «Сейчас в карточке» */
export interface CollabUser {
  id: string;
  name: string;
  color: string;
}

export const LOST_WRITE_ACCESS =
  'У вас больше нет прав на редактирование, офлайн-правки не сохранены';

interface Options {
  boardId: string;
  /** Роль на доске позволяет писать (по данным доски на момент открытия) */
  canEdit: boolean;
  /** Карточки нет или к ней больше нет доступа */
  onGone: () => void;
}

/**
 * Соединение с документом описания карточки card:<cardId> и его локальной копией в IndexedDB.
 * Создаётся при открытии панели и уничтожается при закрытии вместе с Y.Doc.
 *
 * - Документ сначала загружается из IndexedDB: описание видно и без сети.
 *   Правки офлайн сливаются с сервером через Yjs при подключении.
 * - Токен берётся из памяти при каждой авторизации.
 * - unauthorized: один раз обновляем сессию и авторизуемся снова; не вышло — ошибка.
 * - access-revoked (сменились права): авторизуемся заново, сервер выдаст новые права.
 * - Права на запись пропали, а в документе были офлайн-правки: правки не сохранить,
 *   локальная копия очищается, документ загружается заново с сервера.
 */
export function useCollabSession(cardId: string, { boardId, canEdit, onGone }: Options) {
  const { client, state } = useAuth();
  const offline = useOfflineStore();
  const settings = useCollabSettings();
  const { createProvider, createPersistence } = useMemo(() => collabBackends(settings), [settings]);
  const userId = state.status === 'authenticated' ? state.user.id : null;

  const [session, setSession] = useState<CollabSession | null>(null);
  const [status, setStatus] = useState<CollabStatus>('connecting');
  const [error, setError] = useState<string | null>(null);
  /** С сервера документ ещё не приходил */
  const [serverSynced, setServerSynced] = useState(false);
  /** Локальная копия загружена и в ней что-то есть */
  const [localReady, setLocalReady] = useState(false);
  const [localHasData, setLocalHasData] = useState(false);
  const [scope, setScope] = useState<'read-write' | 'readonly' | null>(null);
  const [unsynced, setUnsynced] = useState(0);
  /** Уведомление о потере прав; переживает пересоздание сессии */
  const [notice, setNotice] = useState<string | null>(null);
  /** Пересоздать сессию с чистого листа (после очистки локальной копии) */
  const [generation, setGeneration] = useState(0);

  const onGoneRef = useRef(onGone);
  onGoneRef.current = onGone;
  const canEditRef = useRef(canEdit);
  canEditRef.current = canEdit;

  const user: CollabUser | null =
    state.status === 'authenticated'
      ? { id: state.user.id, name: state.user.name, color: avatarColor(state.user.id) }
      : null;
  const userKey = user ? `${user.id}:${user.name}` : '';

  useEffect(() => {
    if (!userId) return;
    const doc = new Y.Doc();
    const persistence: LocalPersistence = createPersistence(ydocName(userId, cardId), doc);
    const provider = createProvider({
      name: `card:${cardId}`,
      document: doc,
      token: () => client.getAccessToken() ?? '',
    });
    let disposed = false;
    let refreshedOnce = false;
    let authenticated = false;
    let pending = 0;
    /** В локальной копии остались правки, которые сервер не подтвердил (с прошлых сессий) */
    let dirtyFromBefore = false;
    let persistenceGone = false;

    void offline.registerDoc(userId, cardId, boardId);
    void offline.isDocDirty(userId, cardId).then((dirty) => {
      dirtyFromBefore = dirty;
    });

    setSession({ doc, provider });
    setStatus('connecting');
    setError(null);
    setServerSynced(false);
    setLocalReady(false);
    setLocalHasData(false);
    setScope(null);
    setUnsynced(0);

    // Локальные данные есть, если копия в IndexedDB применила к документу хоть одно обновление
    // (y-indexeddb применяет их с origin = сама персистентность)
    let appliedLocally = false;
    const onUpdate = (_update: Uint8Array, origin: unknown) => {
      if (origin === persistence) appliedLocally = true;
    };
    doc.on('update', onUpdate);
    void persistence.whenSynced.then(() => {
      doc.off('update', onUpdate);
      if (disposed) return;
      setLocalReady(true);
      setLocalHasData(appliedLocally);
    });

    const reauthenticate = () => {
      void provider.sendToken().then(() => {
        if (!disposed) provider.startSync();
      });
    };
    const fail = (message: string) => {
      setStatus('error');
      setError(message);
    };
    /** Локальное состояние этой карточки больше не нужно: удаляем копию в IndexedDB */
    const dropLocalCopy = async () => {
      persistenceGone = true;
      await persistence.clearData().catch(() => undefined);
      await offline.forgetDoc(userId, cardId);
    };

    provider.on('status', ({ status: socket }) => {
      if (disposed) return;
      if (socket === 'disconnected') {
        authenticated = false;
        setStatus((current) => (current === 'error' ? current : 'reconnecting'));
      }
    });
    provider.on('unsyncedChanges', ({ number }) => {
      if (disposed) return;
      // Отмечаем «грязную» копию только на переходах 0 ↔ >0, а не на каждое нажатие
      if ((pending === 0) !== (number === 0)) void offline.setDocDirty(userId, cardId, number > 0);
      pending = number;
      setUnsynced(number);
    });
    provider.on('authenticated', ({ scope: granted }) => {
      if (disposed) return;
      authenticated = true;
      refreshedOnce = false;
      // Писали офлайн как editor, а сервер теперь пускает только читать: правки потеряны
      if (granted === 'readonly' && canEditRef.current && (pending > 0 || dirtyFromBefore)) {
        setNotice(LOST_WRITE_ACCESS);
        disposed = true;
        void dropLocalCopy().then(() => setGeneration((g) => g + 1));
        return;
      }
      setScope(granted);
      setError(null);
      setStatus('connected');
    });
    provider.on('synced', ({ state: synced }) => {
      if (!disposed && synced) setServerSynced(true);
    });
    provider.on('authenticationFailed', ({ reason }) => {
      if (disposed) return;
      if (reason === 'not-found') {
        // Карточки нет или доступа больше нет: локальная копия не нужна
        if (pending > 0 || dirtyFromBefore) setNotice(LOST_WRITE_ACCESS);
        void dropLocalCopy();
        return onGoneRef.current();
      }
      if (reason === 'unauthorized' && !refreshedOnce) {
        refreshedOnce = true;
        setStatus('reconnecting');
        client.refreshSession().then(
          (refreshed) => {
            if (disposed) return;
            if (refreshed) reauthenticate();
            else fail('Сессия истекла. Войдите снова, чтобы редактировать описание.');
          },
          () => {
            // Сервер недоступен: правки остаются на устройстве, переподключение позже
            if (!disposed) setStatus('reconnecting');
          },
        );
        return;
      }
      fail(
        reason === 'unauthorized'
          ? 'Сервер не принял вход. Обновите страницу или войдите снова.'
          : 'Не удалось открыть описание карточки.',
      );
    });
    provider.on('close', ({ event }) => {
      if (disposed) return;
      if (event.reason === 'document-deleted') {
        void dropLocalCopy();
        return onGoneRef.current();
      }
      // Права изменились: авторизуемся заново, сервер решит, можно ли теперь писать
      if (authenticated && event.reason === 'access-revoked') {
        authenticated = false;
        setStatus('reconnecting');
        reauthenticate();
      }
    });

    return () => {
      disposed = true;
      provider.destroy();
      if (!persistenceGone) void persistence.destroy();
      doc.destroy();
      setSession(null);
    };
  }, [cardId, boardId, userId, client, offline, createProvider, createPersistence, generation]);

  // Имя и цвет в awareness: по ним другие видят наш курсор и присутствие
  useEffect(() => {
    if (!session?.provider.awareness || !user) return;
    session.provider.awareness.setLocalStateField('user', user);
    // userKey описывает user целиком, сам объект пересоздаётся на каждом рендере
  }, [session, userKey]);

  /**
   * Показывать ли редактор: есть данные с сервера или из локальной копии.
   * Пустой документ до первой синхронизации — ещё не «пустое описание».
   */
  const loaded = serverSynced || (localReady && localHasData);

  return {
    session,
    status,
    error,
    loaded,
    localReady,
    scope,
    user,
    unsynced,
    notice,
    dismissNotice: () => setNotice(null),
  };
}
