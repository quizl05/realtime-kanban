import { Avatar } from '../../../components/Avatar';
import { Chip } from '../../../components/Chip';
import type { Card, User } from '../types';

interface CardTileProps {
  card: Card;
  users: Record<string, User>;
}

export function CardTile({ card, users }: CardTileProps) {
  const assignee = users[card.assigneeId];
  const freshNames = card.freshBy.flatMap((id) => users[id]?.name ?? []);

  return (
    <article
      aria-label={`${card.id}: ${card.title}`}
      className="relative flex animate-rise flex-col gap-2.5 rounded-card border border-white/8 bg-surface bg-linear-to-b from-white/4 to-white/0 p-4 transition duration-300 ease-[cubic-bezier(.2,.8,.2,1)] hover:-translate-y-[3px] hover:border-accent/55 hover:shadow-card-hover active:-translate-y-px active:scale-[.99]"
    >
      <div className="flex items-center gap-2">
        <span className="text-xs font-semibold text-neutral-700">{card.id}</span>
        <Chip>{card.label}</Chip>
      </div>

      <h3 className="text-[15px] leading-[1.3] font-semibold text-pretty">{card.title}</h3>

      <div className="flex flex-wrap items-center gap-2">
        {assignee && <Avatar user={assignee} />}
        {freshNames.length > 0 && (
          <Chip tone="accent">Новое в описании · {freshNames.join(', ')}</Chip>
        )}
      </div>
    </article>
  );
}
