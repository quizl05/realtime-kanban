import type { ReactNode } from 'react';

/** Загрузка страницы: пульсирующая точка, как у индикатора синхронизации в дизайне */
export function LoadingState({ label }: { label: string }) {
  return (
    <div className="flex flex-1 items-center justify-center p-12">
      <p role="status" className="flex items-center gap-2.5 text-sm text-neutral-700">
        <span className="size-2 animate-pulse-dot rounded-full bg-accent shadow-[0_0_10px_var(--color-accent)]" />
        {label}
      </p>
    </div>
  );
}

interface MessageStateProps {
  title: string;
  message: string;
  tone?: 'neutral' | 'danger';
  /** Кнопки и ссылки под текстом */
  actions?: ReactNode;
}

/** Пустое состояние или ошибка: карточка по центру с заголовком, текстом и действиями */
export function MessageState({ title, message, tone = 'neutral', actions }: MessageStateProps) {
  const danger = tone === 'danger';
  return (
    <div className="flex flex-1 items-center justify-center p-12">
      <section
        role={danger ? 'alert' : undefined}
        className={`flex w-full max-w-[440px] flex-col gap-3 rounded-card border p-6 ${
          danger ? 'border-danger/45 bg-danger/12' : 'border-divider bg-surface'
        }`}
      >
        <h1 className="font-heading text-xl font-extrabold">{title}</h1>
        <p className={`text-sm ${danger ? 'text-danger-soft' : 'text-neutral-700'}`}>{message}</p>
        {actions && <div className="mt-2 flex flex-wrap gap-2">{actions}</div>}
      </section>
    </div>
  );
}
