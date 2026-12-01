import { useEffect, useState } from 'react';
import type { PresenceUser } from '../../realtime/events';
import type { AwarenessLike } from './collab-provider';

function readUser(state: Record<string, unknown>): PresenceUser | null {
  const { user } = state;
  if (typeof user !== 'object' || user === null) return null;
  const { id, name } = user as { id?: unknown; name?: unknown };
  return typeof id === 'string' && typeof name === 'string' ? { id, name } : null;
}

/** Кто сейчас открыл документ: по awareness, каждый пользователь один раз, сколько бы ни было вкладок */
export function awarenessUsers(awareness: AwarenessLike): PresenceUser[] {
  const users = new Map<string, PresenceUser>();
  for (const state of awareness.getStates().values()) {
    const user = readUser(state);
    if (user && !users.has(user.id)) users.set(user.id, user);
  }
  return [...users.values()];
}

export function useAwarenessUsers(awareness: AwarenessLike | null | undefined): PresenceUser[] {
  const [users, setUsers] = useState<PresenceUser[]>([]);

  useEffect(() => {
    if (!awareness) {
      setUsers([]);
      return;
    }
    const update = () => setUsers(awarenessUsers(awareness));
    update();
    awareness.on('change', update);
    return () => awareness.off('change', update);
  }, [awareness]);

  return users;
}
