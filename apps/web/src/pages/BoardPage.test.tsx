import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { BoardRole } from '../api/types';
import { createFakeFetch, json, session } from '../test/fake-api';
import { boardDetail, ids, noChanges } from '../test/fake-boards';
import { renderApp } from '../test/render-app';

const BOARD_PATH = `/boards/${ids.board}`;

function renderBoard(role: BoardRole = 'owner') {
  const api = createFakeFetch(({ method, path, body }) => {
    if (path === '/auth/refresh') return json(200, session('token'));
    if (method === 'GET' && path === BOARD_PATH) return json(200, boardDetail(role));
    if (method === 'GET' && path === `${BOARD_PATH}/changes`) return json(200, noChanges());
    // Колонки и карточки создаются с id от клиента
    const { title, id } = (body ?? {}) as { title?: string; id?: string };
    if (method === 'POST' && path === `${BOARD_PATH}/columns`)
      return json(201, { id, boardId: ids.board, title, position: 'a2' });
    if (method === 'POST' && path === `${BOARD_PATH}/columns/${ids.doing}/cards`)
      return json(201, { id, columnId: ids.doing, title, position: 'a0' });
    const cardId = boardDetail().columns[0]?.cards[0]?.id ?? '';
    if (method === 'PATCH' && path === `${BOARD_PATH}/cards/${cardId}`)
      return json(200, { id: cardId, columnId: ids.todo, title, position: 'a0' });
    if (method === 'DELETE') return new Response(null, { status: 204 });
    return json(404, { message: 'Board not found' });
  });
  return { api, ...renderApp(BOARD_PATH, api.fetch) };
}

const column = (name: string) => screen.getByRole('region', { name });

describe('экран доски', () => {
  it('рисует колонки и карточки из API в полученном порядке', async () => {
    renderBoard();

    const columns = await screen.findAllByRole('region');
    expect(columns.map((c) => within(c).getByRole('heading', { level: 2 }).textContent)).toEqual([
      'Бэклог',
      'В работе',
      'Новая колонка',
    ]);
    const backlog = column('Бэклог');
    expect(
      within(backlog)
        .getAllByRole('article')
        .map((card) => card.textContent),
    ).toEqual([expect.stringContaining('Авторизация'), expect.stringContaining('CRUD досок')]);
    expect(within(backlog).getByText('2')).toBeInTheDocument();
    expect(screen.getByRole('navigation', { name: 'Где вы' })).toHaveTextContent(
      'Мои доски · Портфолио',
    );
  });

  it('если доски нет, говорит об этом и ведёт к списку', async () => {
    const api = createFakeFetch(({ path }) =>
      path === '/auth/refresh'
        ? json(200, session('token'))
        : json(404, { message: 'Board not found' }),
    );
    renderApp(`/boards/${ids.todo}`, api.fetch);

    expect(await screen.findByRole('heading', { name: 'Доска не найдена' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'К списку досок' })).toHaveAttribute('href', '/boards');
    // 404 не повторяется
    expect(api.count('GET', `/boards/${ids.todo}`)).toBe(1);
  });

  it('viewer видит доску только для чтения', async () => {
    renderBoard('viewer');

    await screen.findByRole('article', { name: 'Авторизация' });
    expect(screen.getByText('Только просмотр')).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Новая колонка' })).not.toBeInTheDocument();
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    for (const name of [/Добавить/, /Изменить/, /Переименовать/, /Удалить/]) {
      expect(screen.queryByRole('button', { name })).not.toBeInTheDocument();
    }
  });

  it('viewer не может перетаскивать карточки: ни мышью, ни клавиатурой', async () => {
    const { api } = renderBoard('viewer');

    const card = await screen.findByRole('article', { name: 'Авторизация' });
    expect(card).not.toHaveAttribute('tabindex');
    expect(card).not.toHaveAttribute('aria-roledescription');
    expect(card.className).not.toContain('cursor-grab');

    fireEvent.keyDown(card, { code: 'Space', key: ' ' });
    fireEvent.mouseDown(card, { button: 0, clientX: 10, clientY: 10 });
    fireEvent.mouseMove(document, { clientX: 10, clientY: 80 });
    fireEvent.mouseUp(document);

    expect(screen.queryByText(/взята/)).not.toBeInTheDocument();
    expect(api.requests.some((r) => r.path.endsWith('/move'))).toBe(false);
  });

  it('editor берёт карточку с клавиатуры, а клавиши на кнопках внутри её не запускают перенос', async () => {
    renderBoard('editor');

    const card = await screen.findByRole('article', { name: 'Авторизация' });
    expect(card).toHaveAttribute('tabindex', '0');
    expect(card).toHaveAttribute('aria-roledescription', 'перетаскиваемая карточка');
    expect(card.className).toContain('cursor-grab');

    fireEvent.keyDown(within(card).getByRole('button', { name: /Изменить/ }), {
      code: 'Space',
      key: ' ',
    });
    expect(screen.queryByText(/взята/)).not.toBeInTheDocument();

    fireEvent.keyDown(card, { code: 'Space', key: ' ' });
    expect(
      await screen.findByText(/Карточка «Авторизация» взята, колонка «Бэклог», позиция 1 из 2/),
    ).toBeInTheDocument();

    fireEvent.keyDown(card, { code: 'Escape', key: 'Escape' });
    expect(
      await screen.findByText('Перенос отменён, карточка вернулась на место.'),
    ).toBeInTheDocument();
  });

  it('editor добавляет колонку и карточку, кэш обновляется без перезагрузки доски', async () => {
    const { api } = renderBoard('editor');
    await screen.findByRole('region', { name: 'Бэклог' });

    fireEvent.change(screen.getByLabelText('Название колонки'), { target: { value: 'Готово' } });
    fireEvent.click(screen.getByRole('button', { name: 'Добавить колонку' }));
    expect(await screen.findByRole('region', { name: 'Готово' })).toBeInTheDocument();
    expect(screen.getByLabelText('Название колонки')).toHaveValue('');

    const doing = column('В работе');
    fireEvent.click(
      within(doing).getByRole('button', { name: 'Добавить карточку в колонку «В работе»' }),
    );
    fireEvent.change(within(doing).getByLabelText('Название новой карточки'), {
      target: { value: 'Тесты' },
    });
    fireEvent.click(within(doing).getByRole('button', { name: 'Добавить' }));

    expect(await within(doing).findByRole('article', { name: 'Тесты' })).toBeInTheDocument();
    // Обе записи ушли через очередь: с id от клиента и X-Op-Id
    await waitFor(() =>
      expect(
        api.requests.filter((r) => r.method === 'POST' && r.path.startsWith('/boards')),
      ).toHaveLength(2),
    );
    const posts = api.requests.filter((r) => r.method === 'POST' && r.path.startsWith('/boards'));
    expect(posts.map((r) => r.body)).toEqual([
      { id: expect.any(String), title: 'Готово' },
      { id: expect.any(String), title: 'Тесты' },
    ]);
    expect(posts.every((r) => r.headers.get('x-op-id'))).toBe(true);
    expect(await within(doing).findByRole('article', { name: 'Тесты' })).toBeInTheDocument();
    expect(api.count('GET', BOARD_PATH)).toBe(1);
  });

  it('переименовывает карточку и удаляет её только после подтверждения', async () => {
    const { api } = renderBoard();
    await screen.findByRole('article', { name: 'Авторизация' });

    fireEvent.click(screen.getByRole('button', { name: 'Изменить карточку «Авторизация»' }));
    fireEvent.change(screen.getByLabelText('Название карточки'), { target: { value: 'Вход' } });
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }));
    const card = await screen.findByRole('article', { name: 'Вход' });

    fireEvent.click(within(card).getByRole('button', { name: 'Удалить карточку «Вход»' }));
    expect(
      api.count('DELETE', `${BOARD_PATH}/cards/${boardDetail().columns[0]?.cards[0]?.id}`),
    ).toBe(0);
    fireEvent.click(within(card).getByRole('button', { name: 'Да, удалить' }));

    await waitFor(() =>
      expect(screen.queryByRole('article', { name: 'Вход' })).not.toBeInTheDocument(),
    );
    expect(within(column('Бэклог')).getAllByRole('article')).toHaveLength(1);
  });
});
