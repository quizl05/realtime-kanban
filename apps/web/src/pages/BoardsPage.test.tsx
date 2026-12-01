import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { BoardSummary } from '../api/types';
import { createFakeFetch, json, session } from '../test/fake-api';
import { boardSummaries } from '../test/fake-boards';
import { renderApp } from '../test/render-app';

function renderBoards(boards: BoardSummary[], path = '/boards') {
  const created = { id: '55555555-5555-4555-8555-555555555555', title: 'Ремонт', role: 'owner' };
  const api = createFakeFetch(({ method, path: apiPath }) => {
    if (apiPath === '/auth/refresh') return json(200, session('token'));
    if (method === 'GET' && apiPath === '/boards') return json(200, boards);
    if (method === 'POST' && apiPath === '/boards') return json(201, created);
    if (method === 'GET' && apiPath === `/boards/${created.id}`)
      return json(200, { ...created, columns: [] });
    return json(404, { message: 'Not found' });
  });
  return { api, created, ...renderApp(path, api.fetch) };
}

describe('страница списка досок', () => {
  it('показывает доски пользователя с ролью и ссылкой на доску', async () => {
    const { api } = renderBoards(boardSummaries);

    const list = await screen.findByRole('list', { name: 'Ваши доски' });
    const links = within(list).getAllByRole('link');
    expect(links.map((link) => link.getAttribute('href'))).toEqual(
      boardSummaries.map((board) => `/boards/${board.id}`),
    );
    expect(links[0]).toHaveTextContent('Портфолио');
    expect(links[0]).toHaveTextContent('Владелец');
    expect(links[1]).toHaveTextContent('Дом');
    expect(links[1]).toHaveTextContent('Только просмотр');
    expect(api.requests.find((r) => r.path === '/boards')?.authorization).toBe('Bearer token');
  });

  it('без досок показывает пустое состояние', async () => {
    renderBoards([]);

    expect(await screen.findByText('Пока нет ни одной доски')).toBeInTheDocument();
    expect(screen.queryByRole('list', { name: 'Ваши доски' })).not.toBeInTheDocument();
  });

  it('создаёт доску и открывает её', async () => {
    const { api, created, router } = renderBoards([]);
    await screen.findByText('Пока нет ни одной доски');

    const submit = screen.getByRole('button', { name: 'Создать доску' });
    expect(submit).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Название новой доски'), {
      target: { value: '  Ремонт  ' },
    });
    fireEvent.click(submit);

    await waitFor(() => expect(router.state.location.pathname).toBe(`/boards/${created.id}`));
    expect(api.requests.find((r) => r.method === 'POST' && r.path === '/boards')?.body).toEqual({
      title: 'Ремонт',
    });
    expect(await screen.findByText('Добавьте первую колонку')).toBeInTheDocument();
  });

  it('с корня ведёт на список досок', async () => {
    const { router } = renderBoards(boardSummaries, '/');

    await screen.findByRole('list', { name: 'Ваши доски' });
    expect(router.state.location.pathname).toBe('/boards');
  });
});
