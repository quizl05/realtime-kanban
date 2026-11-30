import { useQueryClient } from '@tanstack/react-query';
import { createContext, type ReactNode, useContext, useEffect, useMemo, useState } from 'react';
import * as authApi from '../api/auth';
import type { ApiClient } from '../api/client';
import type { LoginInput, PublicUser, RegisterInput } from '../api/types';

export type AuthState =
  { status: 'loading' } | { status: 'authenticated'; user: PublicUser } | { status: 'anonymous' };

interface AuthContextValue {
  state: AuthState;
  client: ApiClient;
  login(input: LoginInput): Promise<void>;
  register(input: RegisterInput): Promise<void>;
  logout(): Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

const anonymous: AuthState = { status: 'anonymous' };

interface AuthProviderProps {
  client: ApiClient;
  children: ReactNode;
}

/**
 * Сессия пользователя. При загрузке восстанавливает её через /auth/refresh
 * (refresh-токен в httpOnly cookie), access-токен хранит только ApiClient в памяти.
 */
export function AuthProvider({ client, children }: AuthProviderProps) {
  const queryClient = useQueryClient();
  const [state, setState] = useState<AuthState>({ status: 'loading' });

  useEffect(() => {
    let active = true;
    // В StrictMode эффект запускается дважды: refreshSession отдаёт один и тот же запрос
    client
      .refreshSession()
      .then((session) => {
        if (active) setState(session ? { status: 'authenticated', user: session.user } : anonymous);
      })
      .catch(() => {
        if (active) setState(anonymous);
      });

    const unsubscribe = client.onSessionExpired(() => {
      queryClient.clear();
      setState(anonymous);
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, [client, queryClient]);

  const value = useMemo<AuthContextValue>(
    () => ({
      state,
      client,
      login: async (input) => {
        const { user } = await authApi.login(client, input);
        setState({ status: 'authenticated', user });
      },
      register: async (input) => {
        const { user } = await authApi.register(client, input);
        setState({ status: 'authenticated', user });
      },
      logout: async () => {
        try {
          await authApi.logout(client);
        } finally {
          // Даже если сервер недоступен, локально выходим и чистим кэш данных
          queryClient.clear();
          setState(anonymous);
        }
      },
    }),
    [state, client, queryClient],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const value = useContext(AuthContext);
  if (!value) throw new Error('useAuth вызван вне AuthProvider');
  return value;
}
