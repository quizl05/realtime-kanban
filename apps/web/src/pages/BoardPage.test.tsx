import { QueryClientProvider } from '@tanstack/react-query';
import { render, screen, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it } from 'vitest';
import { createQueryClient } from '../app/query-client';
import { routes } from '../app/routes';

function renderAt(path: string) {
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  render(
    <QueryClientProvider client={createQueryClient()}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return router;
}

describe('экран доски', () => {
  it('рисует четыре колонки со счётчиками карточек', async () => {
    renderAt('/boards/realtime-kanban');

    const columns = await screen.findAllByRole('region');
    expect(columns.map((c) => within(c).getByRole('heading', { level: 2 }).textContent)).toEqual([
      'Бэклог',
      'В работе',
      'Ревью',
      'Готово',
    ]);

    const progress = screen.getByRole('region', { name: 'В работе' });
    expect(within(progress).getAllByRole('article')).toHaveLength(3);
    expect(within(progress).getByText('3')).toBeInTheDocument();
  });

  it('показывает карточку с исполнителем и пометкой о новых правках', async () => {
    renderAt('/boards/realtime-kanban');

    const card = await screen.findByRole('article', {
      name: 'RK-7: Очередь синхронизации в IndexedDB',
    });
    expect(within(card).getByText('Фронтенд')).toBeInTheDocument();
    expect(within(card).getByTitle('Вы')).toHaveTextContent('ВЫ');
    expect(within(card).getByText('Новое в описании · Марат')).toBeInTheDocument();
  });

  it('показывает шапку: подпись доски, присутствие и статус синхронизации', async () => {
    renderAt('/boards/realtime-kanban');

    expect(await screen.findByText('Портфолио · realtime-kanban')).toBeInTheDocument();
    expect(
      within(screen.getByRole('list', { name: 'Сейчас на доске' })).getAllByRole('listitem'),
    ).toHaveLength(4);
    expect(screen.getByRole('status')).toHaveTextContent('Синхронизировано · v.148');
    expect(screen.getByRole('button', { name: 'Доска' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('перенаправляет с корня на демо-доску', async () => {
    const router = renderAt('/');

    await screen.findByRole('region', { name: 'Бэклог' });
    expect(router.state.location.pathname).toBe('/boards/realtime-kanban');
  });
});
