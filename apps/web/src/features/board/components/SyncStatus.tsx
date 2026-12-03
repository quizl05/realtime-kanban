import type { SyncState } from '../types';

const variants = {
  synced: {
    pill: 'border-divider text-ink',
    dot: 'bg-accent shadow-[0_0_10px_var(--color-accent)]',
  },
  sending: {
    pill: 'border-divider text-ink',
    dot: 'bg-accent-400 shadow-[0_0_10px_var(--color-accent-400)]',
  },
  connecting: {
    pill: 'border-divider text-ink',
    dot: 'bg-accent-400 shadow-[0_0_10px_var(--color-accent-400)]',
  },
  connected: {
    pill: 'border-divider text-ink',
    dot: 'bg-accent shadow-[0_0_10px_var(--color-accent)]',
  },
  reconnecting: {
    pill: 'border-danger/50 bg-danger/12 text-danger-soft',
    dot: 'bg-danger shadow-[0_0_10px_var(--color-danger)]',
  },
  offline: {
    pill: 'border-danger/50 bg-danger/12 text-danger-soft',
    dot: 'bg-danger shadow-[0_0_10px_var(--color-danger)]',
  },
} as const;

function labelOf(state: SyncState): string {
  switch (state.kind) {
    case 'synced':
      return `Синхронизировано · v.${state.version}`;
    case 'sending':
      return 'Отправка…';
    case 'offline':
      return state.queued > 0
        ? `Нет соединения (изменения сохраняются на устройстве) · в очереди: ${state.queued}`
        : 'Нет соединения (изменения сохраняются на устройстве)';
    case 'connecting':
      return 'Подключение…';
    case 'connected':
      return 'Подключено';
    case 'reconnecting':
      return 'Переподключение…';
  }
}

export function SyncStatus({ state }: { state: SyncState }) {
  const v = variants[state.kind];
  return (
    <div
      role="status"
      className={`flex min-w-[220px] items-center gap-2 rounded-full border px-3.5 py-[7px] text-[13px] transition-colors duration-400 ${v.pill}`}
    >
      <span className={`size-2 flex-none animate-pulse-dot rounded-full ${v.dot}`} />
      <span>{labelOf(state)}</span>
    </div>
  );
}
