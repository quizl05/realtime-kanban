import { useState } from 'react';
import { useAuth } from '../../auth/AuthProvider';
import { Button } from '../../components/Button';

/** Имя текущего пользователя и кнопка выхода в шапке */
export function UserMenu() {
  const { state, logout } = useAuth();
  const [leaving, setLeaving] = useState(false);

  if (state.status !== 'authenticated') return null;

  const onLogout = () => {
    setLeaving(true);
    void logout().finally(() => setLeaving(false));
  };

  return (
    <div className="flex items-center gap-3">
      <span className="text-sm text-neutral-800" title={state.user.email}>
        {state.user.name}
      </span>
      <Button variant="secondary" onClick={onLogout} disabled={leaving}>
        Выйти
      </Button>
    </div>
  );
}
