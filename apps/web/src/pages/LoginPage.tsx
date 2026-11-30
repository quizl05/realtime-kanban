import { useMutation } from '@tanstack/react-query';
import type { FormEvent } from 'react';
import { Link, Navigate, useLocation } from 'react-router';
import { useAuth } from '../auth/AuthProvider';
import { authErrorMessage } from '../auth/error-message';
import { redirectTarget } from '../auth/RequireAuth';
import { Button } from '../components/Button';
import { TextField } from '../components/TextField';
import { AuthLayout } from '../features/auth/AuthLayout';
import { FormError } from '../features/auth/FormError';

const field = (data: FormData, name: string) => String(data.get(name) ?? '');

export function LoginPage() {
  const { state, login } = useAuth();
  const location = useLocation();
  const mutation = useMutation({ mutationFn: login });

  if (state.status === 'authenticated') {
    return <Navigate to={redirectTarget(location.state)} replace />;
  }

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    mutation.mutate({ email: field(data, 'email'), password: field(data, 'password') });
  };

  return (
    <AuthLayout
      title="Вход"
      subtitle="Доски, карточки и правки коллег в реальном времени."
      footer={
        <>
          Нет аккаунта?{' '}
          <Link
            to="/register"
            state={location.state}
            className="text-accent-700 underline-offset-[3px] hover:text-accent"
          >
            Зарегистрироваться
          </Link>
        </>
      }
    >
      <form onSubmit={onSubmit} className="flex flex-col gap-4">
        {mutation.isError && <FormError message={authErrorMessage(mutation.error)} />}
        <TextField label="Email" name="email" type="email" autoComplete="email" required />
        <TextField
          label="Пароль"
          name="password"
          type="password"
          autoComplete="current-password"
          required
        />
        <Button type="submit" disabled={mutation.isPending} className="mt-2 py-2.5 text-sm">
          {mutation.isPending ? 'Входим…' : 'Войти'}
        </Button>
      </form>
    </AuthLayout>
  );
}
