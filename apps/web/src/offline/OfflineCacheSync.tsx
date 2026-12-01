import { useQueryClient } from '@tanstack/react-query';
import { type ReactNode, useEffect } from 'react';
import { useAuth } from '../auth/AuthProvider';
import { useOfflineStore } from './OfflineProvider';

/**
 * Пока пользователь вошёл, кэш досок восстанавливается из IndexedDB и сохраняется туда же
 * под ключом этого пользователя. Смена пользователя — другой ключ, чужой кэш не виден.
 */
export function OfflineCacheSync({ children }: { children: ReactNode }) {
  const store = useOfflineStore();
  const queryClient = useQueryClient();
  const { state } = useAuth();
  const userId = state.status === 'authenticated' ? state.user.id : null;

  useEffect(() => {
    if (!userId) return;
    const { stop } = store.startPersisting(queryClient, userId);
    return stop;
  }, [store, queryClient, userId]);

  return children;
}
