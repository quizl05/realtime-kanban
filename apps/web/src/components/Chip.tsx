import type { ReactNode } from 'react';

const tones = {
  neutral: 'bg-neutral-200 text-neutral-800',
  accent: 'border border-accent/25 bg-accent-100 text-accent-800',
} as const;

interface ChipProps {
  tone?: keyof typeof tones;
  children: ReactNode;
}

export function Chip({ tone = 'neutral', children }: ChipProps) {
  return <span className={`rounded-chip px-2 py-0.5 text-[11px] ${tones[tone]}`}>{children}</span>;
}
