import { useEffect, useRef, useState } from 'react';
import * as Y from 'yjs';
import { useAuth } from '../../auth/AuthProvider';
import { avatarColor } from '../board/presence';
import { type CollabProvider, useCreateCollabProvider } from './collab-provider';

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

interface Options {
  /** Карточки нет или к ней больше нет доступа */
  onGone: () => void;
}

/**
 * Соединение с документом описания карточки card:<cardId>.
 * Создаётся при открытии панели и уничтожается при закрытии, вместе с Y.Doc.
 *
 * - Токен берётся из памяти при каждой авторизации.
 * - Сервер отклонил токен (unauthorized): один раз обновляем сессию и авторизуемся снова;
 *   не вышло — ошибка, без повторов.
 * - Сервер закрыл соединение из-за смены прав (access-revoked): авторизуемся заново,
 *   сервер выдаст соединение с новыми правами (read-write или readonly).
 */
export function useCollabSession(cardId: string, { onGone }: Options) {
  const { client, state } = useAuth();
  const createProvider = useCreateCollabProvider();
  const [session, setSession] = useState<CollabSession | null>(null);
  const [status, setStatus] = useState<CollabStatus>('connecting');
  const [error, setError] = useState<string | null>(null);
  /** Документ хотя бы раз синхронизировался: до этого показываем скелетон */
  const [loaded, setLoaded] = useState(false);
  const [scope, setScope] = useState<'read-write' | 'readonly' | null>(null);

  const onGoneRef = useRef(onGone);
  onGoneRef.current = onGone;

  const user: CollabUser | null =
    state.status === 'authenticated'
      ? { id: state.user.id, name: state.user.name, color: avatarColor(state.user.id) }
      : null;
  const userKey = user ? `${user.id}:${user.name}` : '';

  useEffect(() => {
    const doc = new Y.Doc();
    const provider = createProvider({
      name: `card:${cardId}`,
      document: doc,
      token: () => client.getAccessToken() ?? '',
    });
    let disposed = false;
    let refreshedOnce = false;
    let authenticated = false;

    setSession({ doc, provider });
    setStatus('connecting');
    setError(null);
    setLoaded(false);
    setScope(null);

    const reauthenticate = () => {
      void provider.sendToken().then(() => {
        if (!disposed) provider.startSync();
      });
    };
    const fail = (message: string) => {
      setStatus('error');
      setError(message);
    };

    provider.on('status', ({ status: socket }) => {
      if (disposed) return;
      if (socket === 'disconnected') {
        authenticated = false;
        setStatus((current) => (current === 'error' ? current : 'reconnecting'));
      }
    });
    provider.on('authenticated', ({ scope: granted }) => {
      if (disposed) return;
      authenticated = true;
      // Успешная авторизация: следующий истёкший токен снова можно обновить один раз
      refreshedOnce = false;
      setScope(granted);
      setError(null);
      setStatus('connected');
    });
    provider.on('synced', ({ state: synced }) => {
      if (!disposed && synced) setLoaded(true);
    });
    provider.on('authenticationFailed', ({ reason }) => {
      if (disposed) return;
      if (reason === 'not-found') return onGoneRef.current();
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
            if (!disposed)
              fail('Не удалось обновить сессию. Проверьте подключение и обновите страницу.');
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
      if (event.reason === 'document-deleted') return onGoneRef.current();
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
      doc.destroy();
      setSession(null);
    };
  }, [cardId, client, createProvider]);

  // Имя и цвет в awareness: по ним другие видят наш курсор и присутствие
  useEffect(() => {
    if (!session?.provider.awareness || !user) return;
    session.provider.awareness.setLocalStateField('user', user);
    // userKey описывает user целиком, сам объект пересоздаётся на каждом рендере
  }, [session, userKey]);

  return { session, status, error, loaded, scope, user };
}
