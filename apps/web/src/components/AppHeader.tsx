import type { ReactNode } from 'react';

interface AppHeaderProps {
  /** Подпись рядом с логотипом: раздел или путь к доске */
  subtitle: ReactNode;
  /** Элементы слева (после подписи) */
  start?: ReactNode;
  /** Элементы справа */
  end?: ReactNode;
}

export function AppHeader({ subtitle, start, end }: AppHeaderProps) {
  return (
    <header className="sticky top-0 z-15 flex flex-wrap items-center gap-6 border-b border-white/7 bg-bg/70 px-6 py-3 backdrop-blur-[14px]">
      <div className="flex items-center gap-2.5">
        <span
          aria-hidden
          className="size-6 rounded-segment bg-linear-135 from-accent to-sky shadow-logo"
        />
        <span className="font-heading text-lg font-extrabold">Realtime Kanban</span>
      </div>
      <nav aria-label="Где вы" className="text-sm text-neutral-700">
        {subtitle}
      </nav>
      {start}
      <div className="flex-1" />
      {end}
    </header>
  );
}
