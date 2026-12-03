import { useRef, useState } from 'react';
import { useAuth } from '../../auth/AuthProvider';
import { Button } from '../../components/Button';
import { Dialog } from '../../components/Dialog';
import { useQueueSnapshot } from '../../offline/OpQueueProvider';

export const UNSYNCED_LOGOUT_WARNING = 'Несинхронизированные изменения будут потеряны';

/** Имя текущего пользователя и кнопка выхода в шапке */
export function UserMenu() {
  const { state, logout } = useAuth();
  const { ops } = useQueueSnapshot();
  const [leaving, setLeaving] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const logoutButton = useRef<HTMLButtonElement>(null);

  if (state.status !== 'authenticated') return null;

  const doLogout = () => {
    setConfirming(false);
    setLeaving(true);
    // Выход удаляет и очередь операций (вместе с остальным офлайн-кэшем)
    void logout().finally(() => setLeaving(false));
  };

  // Есть неотправленные операции: выход их потеряет, поэтому сначала спрашиваем
  const onLogout = () => (ops.length > 0 ? setConfirming(true) : doLogout());

  return (
    <div className="flex items-center gap-3">
      <span className="text-sm text-neutral-800" title={state.user.email}>
        {state.user.name}
      </span>
      <Button ref={logoutButton} variant="secondary" onClick={onLogout} disabled={leaving}>
        Выйти
      </Button>
      {confirming && (
        <Dialog
          title="Выйти из аккаунта?"
          onClose={() => setConfirming(false)}
          returnFocusRef={logoutButton}
        >
          <p className="text-sm text-neutral-800">
            {UNSYNCED_LOGOUT_WARNING}: на сервер ещё не отправлено изменений — {ops.length}.
          </p>
          <div className="flex gap-2">
            <Button variant="danger" onClick={doLogout}>
              Выйти и потерять изменения
            </Button>
            <Button variant="ghost" onClick={() => setConfirming(false)}>
              Отмена
            </Button>
          </div>
        </Dialog>
      )}
    </div>
  );
}
