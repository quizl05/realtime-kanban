import type { ReactNode } from 'react';

interface AuthLayoutProps {
  title: string;
  subtitle: string;
  children: ReactNode;
  footer: ReactNode;
}

/** Каркас страниц входа и регистрации: логотип и карточка формы по центру */
export function AuthLayout({ title, subtitle, children, footer }: AuthLayoutProps) {
  return (
    <div className="flex min-h-screen flex-col items-center justify-center gap-8 bg-app px-4 py-12 text-ink">
      <div className="flex items-center gap-2.5">
        <span
          aria-hidden
          className="size-6 rounded-segment bg-linear-135 from-accent to-sky shadow-logo"
        />
        <span className="font-heading text-lg font-extrabold">Realtime Kanban</span>
      </div>

      <main className="flex w-full max-w-[400px] flex-col gap-6 rounded-card border border-divider bg-surface bg-linear-to-b from-accent-100 to-transparent p-6 shadow-lg">
        <div className="flex flex-col gap-1">
          <h1 className="font-heading text-[25px] leading-tight font-extrabold tracking-[-0.015em]">
            {title}
          </h1>
          <p className="text-sm text-neutral-700">{subtitle}</p>
        </div>
        {children}
      </main>

      <p className="text-sm text-neutral-700">{footer}</p>
    </div>
  );
}
