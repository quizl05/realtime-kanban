import { Avatar } from '../../../components/Avatar';
import type { Board } from '../types';

type PresenceStackProps = Pick<Board, 'presence' | 'users'>;

export function PresenceStack({ presence, users }: PresenceStackProps) {
  return (
    <ul aria-label="Сейчас на доске" className="flex items-center gap-1.5">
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
