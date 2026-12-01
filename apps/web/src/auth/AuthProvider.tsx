import { useQueryClient } from '@tanstack/react-query';
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import * as authApi from '../api/auth';
import { type ApiClient, ApiError } from '../api/client';
import type { AuthResponse, LoginInput, PublicUser, RegisterInput } from '../api/types';
import { useOfflineStore } from '../offline/OfflineProvider';

export type AuthState =
  | { status: 'loading' }
  | {
      status: 'authenticated';
      user: PublicUser;
      /**
       * Вход подтверждён только сохранёнными на устройстве данными: сервер недоступен,
       * access-токена нет. Доски читаются из офлайн-кэша; как только сервер ответит, сессия
       * проверится по-настоящему.
       */
      offlineOnly: boolean;
    }
  | { status: 'anonymous' };

interface AuthContextValue {
  state: AuthState;
  client: ApiClient;
  login(input: LoginInput): Promise<void>;
  register(input: RegisterInput): Promise<void>;
  logout(): Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

const anonymous: AuthState = { status: 'anonymous' };

/** Как часто в режиме «только офлайн» пробовать подтвердить сессию на сервере */
const OFFLINE_RETRY_MS = 15_000;

/**
 * Итог /auth/refresh. Различаем явно:
 * - session — сервер подтвердил сессию;
 * - unauthorized — сервер ответил 401 (или другим 4xx): сессии нет, выходим как раньше;
 * - unreachable — сервер не ответил (нет сети, обрыв, 5xx): сессию не трогаем.
 */
export type RefreshOutcome =
  { kind: 'session'; session: AuthResponse } | { kind: 'unauthorized' } | { kind: 'unreachable' };

export async function tryRefresh(client: ApiClient): Promise<RefreshOutcome> {
  try {
    const session = await client.refreshSession();
    return session ? { kind: 'session', session } : { kind: 'unauthorized' };
  } catch (error) {
    if (error instanceof ApiError && error.status < 500) return { kind: 'unauthorized' };
    return { kind: 'unreachable' };
  }
}

interface AuthProviderProps {
  client: ApiClient;
  children: ReactNode;
}

/**
 * Сессия пользователя. При загрузке восстанавливает её через /auth/refresh
 * (refresh-токен в httpOnly cookie), access-токен хранит только ApiClient в памяти.
 * Без сети пускает по последнему пользователю с устройства в режиме «только офлайн».
 */
export function AuthProvider({ client, children }: AuthProviderProps) {
  const queryClient = useQueryClient();
  const offline = useOfflineStore();
  const [state, setState] = useState<AuthState>({ status: 'loading' });
  const userId = state.status === 'authenticated' ? state.user.id : null;
  const userIdRef = useRef<string | null>(null);
  userIdRef.current = userId;

  /** Выход: весь офлайн-кэш пользователя (доски и Yjs-документы) удаляется */
  const signOut = (id: string | null) => {
    queryClient.clear();
    setState(anonymous);
    if (id) void offline.clearUser(id);
  };
  const signOutRef = useRef(signOut);
  signOutRef.current = signOut;

  useEffect(() => {
    let active = true;
    // В StrictMode эффект запускается дважды: refreshSession отдаёт один и тот же запрос
    void tryRefresh(client).then(async (outcome) => {
      if (!active) return;
      if (outcome.kind === 'session') {
        setState({ status: 'authenticated', user: outcome.session.user, offlineOnly: false });
        return;
      }
      const lastUser = await offline.loadLastUser();
      if (!active) return;
      if (outcome.kind === 'unauthorized') {
        // Сервер сказал: сессии нет. Выход как раньше, вместе с офлайн-кэшем того, кто был
        signOutRef.current(lastUser?.id ?? null);
        return;
      }
      setState(
        lastUser ? { status: 'authenticated', user: lastUser, offlineOnly: true } : anonymous,
      );
    });

    const unsubscribe = client.onSessionExpired(() => signOutRef.current(userIdRef.current));
    return () => {
      active = false;
      unsubscribe();
    };
  }, [client, offline]);

  const offlineOnly = state.status === 'authenticated' && state.offlineOnly;

  // «Только офлайн»: при появлении сети и время от времени пробуем подтвердить сессию
  useEffect(() => {
    if (!offlineOnly) return;
    let active = true;
    let checking = false;
    const check = async () => {
      if (checking) return;
      checking = true;
      const outcome = await tryRefresh(client);
      checking = false;
      if (!active) return;
      if (outcome.kind === 'session') {
        setState({ status: 'authenticated', user: outcome.session.user, offlineOnly: false });
      } else if (outcome.kind === 'unauthorized') {
        signOutRef.current(userIdRef.current);
      }
    };
    const onOnline = () => void check();
    window.addEventListener('online', onOnline);
    const timer = setInterval(onOnline, OFFLINE_RETRY_MS);
    return () => {
      active = false;
      window.removeEventListener('online', onOnline);
      clearInterval(timer);
    };
  }, [offlineOnly, client]);

  // Подтверждённый вход запоминаем: по нему приложение откроется без сети (только id, email, имя)
  useEffect(() => {
    if (state.status === 'authenticated' && !state.offlineOnly)
      void offline.saveLastUser(state.user);
  }, [state, offline]);

  const value = useMemo<AuthContextValue>(
    () => ({
      state,
      client,
      login: async (input) => {
        const { user } = await authApi.login(client, input);
        setState({ status: 'authenticated', user, offlineOnly: false });
      },
      register: async (input) => {
        const { user } = await authApi.register(client, input);
        setState({ status: 'authenticated', user, offlineOnly: false });
      },
      logout: async () => {
        try {
          await authApi.logout(client);
        } finally {
          // Даже если сервер недоступен, локально выходим и чистим кэш данных
          signOutRef.current(userIdRef.current);
        }
      },
    }),
    [state, client],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const value = useContext(AuthContext);
  if (!value) throw new Error('useAuth вызван вне AuthProvider');
  return value;
}
