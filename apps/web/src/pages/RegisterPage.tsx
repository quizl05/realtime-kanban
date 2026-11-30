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

// Те же границы, что в Zod-схеме API (apps/api/src/modules/auth/auth.schemas.ts)
const PASSWORD_MIN = 8;
const PASSWORD_MAX = 128;

const field = (data: FormData, name: string) => String(data.get(name) ?? '');

export function RegisterPage() {
  const { state, register } = useAuth();
  const location = useLocation();
  const mutation = useMutation({ mutationFn: register });

  if (state.status === 'authenticated') {
    return <Navigate to={redirectTarget(location.state)} replace />;
  }

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    mutation.mutate({
      name: field(data, 'name'),
      email: field(data, 'email'),
      password: field(data, 'password'),
    });
  };

  return (
    <AuthLayout
      title="Регистрация"
      subtitle="Создайте аккаунт, чтобы работать с досками вместе с командой."
      footer={
        <>
          Уже есть аккаунт?{' '}
          <Link
            to="/login"
            state={location.state}
            className="text-accent-700 underline-offset-[3px] hover:text-accent"
          >
            Войти
          </Link>
        </>
      }
    >
      <form onSubmit={onSubmit} className="flex flex-col gap-4">
        {mutation.isError && <FormError message={authErrorMessage(mutation.error)} />}
        <TextField label="Имя" name="name" autoComplete="name" required maxLength={100} />
        <TextField label="Email" name="email" type="email" autoComplete="email" required />
        <TextField
          label="Пароль"
          name="password"
          type="password"
          autoComplete="new-password"
          required
          minLength={PASSWORD_MIN}
          maxLength={PASSWORD_MAX}
          hint={`От ${PASSWORD_MIN} до ${PASSWORD_MAX} символов`}
        />
        <Button type="submit" disabled={mutation.isPending} className="mt-2 py-2.5 text-sm">
          {mutation.isPending ? 'Создаём аккаунт…' : 'Зарегистрироваться'}
        </Button>
      </form>
    </AuthLayout>
  );
}
