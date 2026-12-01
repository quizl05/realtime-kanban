import type { PresenceUser } from '../../realtime/events';
import type { Presence, User } from './types';

const AVATAR_COLORS = 6;

/** Цвет пользователя из палитры темы: один и тот же у пользователя на всех устройствах */
export function avatarColor(userId: string): string {
  let hash = 0;
  for (const char of userId) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return `var(--color-avatar-${(hash % AVATAR_COLORS) + 1})`;
}

function initials(name: string): string {
  const letters = name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((word) => word[0]?.toUpperCase() ?? '');
  return letters.join('') || '?';
}

/** Данные для PresenceStack из списка присутствия сервера; себя показываем как «Вы» первым */
export function presenceView(users: PresenceUser[], meId: string | null, activity = 'на доске') {
  const sorted = [...users].sort((a, b) => Number(b.id === meId) - Number(a.id === meId));
  const byId: Record<string, User> = {};
  const presence: Presence[] = [];
  for (const user of sorted) {
    const me = user.id === meId;
    byId[user.id] = {
      id: user.id,
      name: me ? 'Вы' : user.name,
      fullName: me ? `${user.name} (вы)` : user.name,
      initials: me ? 'ВЫ' : initials(user.name),
      color: avatarColor(user.id),
    };
    presence.push({ userId: user.id, activity });
  }
  return { presence, users: byId };
}
