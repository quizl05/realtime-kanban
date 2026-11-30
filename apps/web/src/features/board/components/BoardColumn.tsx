import type { Column, User } from '../types';
import { CardTile } from './CardTile';

interface BoardColumnProps {
  column: Column;
  users: Record<string, User>;
}

export function BoardColumn({ column, users }: BoardColumnProps) {
  const headingId = `column-${column.id}`;

  return (
    <section
      aria-labelledby={headingId}
      className="w-[300px] flex-none self-stretch border-r border-white/6 px-5"
    >
      <div className="flex items-baseline gap-2.5 border-b border-accent-300 pb-3">
        <h2 id={headingId} className="font-heading text-[17px] font-extrabold">
          {column.title}
        </h2>
        <span className="text-[13px] text-neutral-700">{column.cards.length}</span>
      </div>

      <div className="flex min-h-80 flex-col gap-3 pt-4 pb-12">
        {column.cards.map((card) => (
          <CardTile key={card.id} card={card} users={users} />
        ))}
      </div>
    </section>
  );
}
