import { type KeyboardEvent, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Button } from '../components/Button';
import { useQueueSnapshot } from '../offline/OpQueueProvider';
import type { PwaUpdater } from './pwa-update';

export const UPDATE_AVAILABLE = 'Доступна новая версия';

interface UpdateNoticeProps {
  updater: PwaUpdater;
  /** Сколько операций ещё не отправлено на сервер */
  unsynced: number;
}

/**
 * «Доступна новая версия»: обновление только по кнопке. Если в очереди есть неотправленные
 * операции, сначала предупреждаем и обновляем только после подтверждения.
 */
export function UpdateNotice({ updater, unsynced }: UpdateNoticeProps) {
  const { needRefresh } = useSyncExternalStore(updater.subscribe, updater.getSnapshot);
  const [confirming, setConfirming] = useState(false);
  const [updating, setUpdating] = useState(false);
  const confirmButton = useRef<HTMLButtonElement>(null);

  // Предупреждение появилось по нажатию «Обновить»: фокус на его главную кнопку
  useEffect(() => {
    if (confirming) confirmButton.current?.focus();
  }, [confirming]);

  if (!needRefresh) return null;

  const update = () => {
    setUpdating(true);
    void updater.update().finally(() => setUpdating(false));
  };
  const onUpdate = () => (unsynced > 0 ? setConfirming(true) : update());
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key === 'Escape' && confirming) {
      event.stopPropagation();
      setConfirming(false);
    }
  };

  return (
    <section
      aria-labelledby="pwa-update-title"
      onKeyDown={onKeyDown}
      className="fixed right-6 bottom-6 z-50 flex w-[min(420px,calc(100%-32px))] flex-col gap-3 rounded-group border border-accent-300 bg-surface px-4 py-3 text-sm text-ink shadow-lg"
    >
      <div role="status" className="flex items-start gap-2.5">
        <span className="mt-1.5 size-2 flex-none rounded-full bg-accent shadow-logo" />
        <div className="flex flex-col gap-1">
          <h2 id="pwa-update-title" className="font-heading font-extrabold">
            {UPDATE_AVAILABLE}
          </h2>
          {confirming ? (
            <p className="text-danger-soft">
              Есть несинхронизированные изменения: {unsynced}. Они сохранены на устройстве, но
              надёжнее дождаться, пока они отправятся. Обновить всё равно?
            </p>
          ) : (
            <p className="text-neutral-700">Обновите приложение, чтобы получить её.</p>
          )}
        </div>
      </div>
      <div className="flex justify-end gap-2">
        {confirming ? (
          <>
            <Button variant="ghost" onClick={() => setConfirming(false)} disabled={updating}>
              Подождать
            </Button>
            <Button ref={confirmButton} variant="danger" onClick={update} disabled={updating}>
              Обновить всё равно
            </Button>
          </>
        ) : (
          <>
            <Button variant="ghost" onClick={() => updater.dismiss()} disabled={updating}>
              Позже
            </Button>
            <Button onClick={onUpdate} disabled={updating}>
              {updating ? 'Обновляем…' : 'Обновить'}
            </Button>
          </>
        )}
      </div>
    </section>
  );
}

/** Уведомление об обновлении с числом неотправленных операций из очереди */
export function PwaUpdateNotice({ updater }: { updater: PwaUpdater }) {
  const { ops } = useQueueSnapshot();
  return <UpdateNotice updater={updater} unsynced={ops.length} />;
}
