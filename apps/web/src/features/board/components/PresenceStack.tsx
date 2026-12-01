import { Avatar } from '../../../components/Avatar';
import type { Presence, User } from '../types';

interface PresenceStackProps {
  presence: Presence[];
  users: Record<string, User>;
  /** Подпись списка для скринридеров */
  label?: string;
}

export function PresenceStack({ presence, users, label = 'Сейчас на доске' }: PresenceStackProps) {
  return (
    <ul aria-label={label} className="flex items-center gap-1.5">
      {presence.map(({ userId, activity }) => {
        const user = users[userId];
        if (!user) return null;
        return (
          <li key={userId}>
            <Avatar user={user} size="md" title={`${user.fullName} — ${activity}`} />
          </li>
        );
      })}
    </ul>
  );
}
