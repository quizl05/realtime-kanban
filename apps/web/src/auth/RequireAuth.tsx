import { Navigate, Outlet, useLocation } from 'react-router';
import { useAuth } from './AuthProvider';

export interface RedirectState {
  /** Куда вернуть пользователя после входа */
  from?: string;
}

/** Layout-маршрут: пускает дальше только с активной сессией, иначе ведёт на /login */
export function RequireAuth() {
  const { state } = useAuth();
  const location = useLocation();

  if (state.status === 'loading') {
    return (
      <p role="status" className="p-6 text-neutral-700">
        Восстанавливаем сессию…
      </p>
    );
  }
  if (state.status === 'anonymous') {
    const redirect: RedirectState = { from: `${location.pathname}${location.search}` };
    return <Navigate to="/login" replace state={redirect} />;
  }
  return <Outlet />;
}

/** Адрес возврата из state редиректа; только внутренние пути */
export function redirectTarget(state: unknown): string {
  const from = (state as RedirectState | null)?.from;
  return typeof from === 'string' && from.startsWith('/') && !from.startsWith('//') ? from : '/';
}
