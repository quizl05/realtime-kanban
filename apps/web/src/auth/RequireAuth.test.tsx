import { fireEvent, screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { createFakeFetch, json, session, testUser } from '../test/fake-api';
import { renderApp } from '../test/render-app';

const BOARDS_PATH = '/boards';

function fillAndSubmit(fields: Record<string, string>, button: string) {
  for (const [label, value] of Object.entries(fields)) {
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  }
  fireEvent.click(screen.getByRole('button', { name: button }));
}

describe('защищённые маршруты', () => {
  it('без сессии ведут на страницу входа', async () => {
    const api = createFakeFetch(() => json(401, {}));
    const { router } = renderApp(BOARDS_PATH, api.fetch);

    expect(await screen.findByRole('heading', { name: 'Вход' })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/login');
    expect(api.count('POST', '/auth/refresh')).toBe(1);
  });

  it('после входа возвращают на исходную страницу', async () => {
    const api = createFakeFetch(({ path, body }) => {
      if (path === '/auth/login') {
        const { password } = body as { password: string };
        return password === 'correct horse'
          ? json(200, session('token-1'))
          : json(401, { message: 'Invalid email or password' });
      }
      if (path === '/boards') return json(200, []);
      return json(401, {});
    });
    const { router, client } = renderApp(BOARDS_PATH, api.fetch);
    await screen.findByRole('heading', { name: 'Вход' });

    fillAndSubmit({ Email: testUser.email, Пароль: 'wrong password' }, 'Войти');
    expect(await screen.findByRole('alert')).toHaveTextContent('Неверный email или пароль.');

    fillAndSubmit({ Email: testUser.email, Пароль: 'correct horse' }, 'Войти');
    expect(await screen.findByRole('heading', { name: 'Доски' })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe(BOARDS_PATH);
    expect(screen.getByText(testUser.name)).toBeInTheDocument();
    expect(client.getAccessToken()).toBe('token-1');
  });

  it('восстанавливают сессию через /auth/refresh и пускают сразу', async () => {
    const api = createFakeFetch(({ path }) =>
      path === '/auth/refresh' ? json(200, session('restored')) : json(200, []),
    );
    const { router } = renderApp(BOARDS_PATH, api.fetch);

    expect(await screen.findByRole('heading', { name: 'Доски' })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe(BOARDS_PATH);
  });

  it('выход вызывает /auth/logout и ведёт на страницу входа', async () => {
    const api = createFakeFetch(({ path }) => {
      if (path === '/auth/refresh') return json(200, session('restored'));
      if (path === '/auth/logout') return new Response(null, { status: 204 });
      return json(200, []);
    });
    const { router, client } = renderApp(BOARDS_PATH, api.fetch);
    await screen.findByRole('heading', { name: 'Доски' });

    fireEvent.click(screen.getByRole('button', { name: 'Выйти' }));

    expect(await screen.findByRole('heading', { name: 'Вход' })).toBeInTheDocument();
    expect(api.count('POST', '/auth/logout')).toBe(1);
    expect(router.state.location.pathname).toBe('/login');
    expect(client.getAccessToken()).toBeNull();
  });

  it('регистрация входит в аккаунт и открывает список досок', async () => {
    const api = createFakeFetch(({ path }) => {
      if (path === '/auth/register') return json(201, session('fresh'));
      if (path === '/boards') return json(200, []);
      return json(401, {});
    });
    const { router } = renderApp('/register', api.fetch);
    await screen.findByRole('heading', { name: 'Регистрация' });

    fillAndSubmit(
      { Имя: testUser.name, Email: testUser.email, Пароль: 'correct horse' },
      'Зарегистрироваться',
    );

    await waitFor(() => expect(router.state.location.pathname).toBe(BOARDS_PATH));
    expect(api.requests.find((r) => r.path === '/auth/register')?.body).toEqual({
      name: testUser.name,
      email: testUser.email,
      password: 'correct horse',
    });
  });
});
