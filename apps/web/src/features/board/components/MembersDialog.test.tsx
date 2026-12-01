import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { BoardRole, Member } from '../../../api/types';
import { createFakeFetch, json, session, testUser } from '../../../test/fake-api';
import { boardDetail, boardSummaries, ids } from '../../../test/fake-boards';
import { renderApp } from '../../../test/render-app';

const BOARD_PATH = `/boards/${ids.board}`;
const MEMBERS_PATH = `${BOARD_PATH}/members`;

const member = (id: string, name: string, role: BoardRole): Member => ({
  id,
  name,
  email: `${id}@example.com`,
  role,
});

/** Текущий пользователь (testUser) с ролью myRole и ещё один участник */
function team(myRole: BoardRole): Member[] {
  return [
    { ...testUser, role: myRole },
    myRole === 'owner' ? member('user-2', 'Марат', 'editor') : member('user-2', 'Марат', 'owner'),
  ];
}

function renderBoard(myRole: BoardRole) {
  const members = team(myRole);
  let left = false;
  const api = createFakeFetch(({ method, path, body }) => {
    if (path === '/auth/refresh') return json(200, session('token'));
    if (method === 'GET' && path === '/boards')
      return json(200, left ? boardSummaries.filter((b) => b.id !== ids.board) : boardSummaries);
    if (method === 'GET' && path === BOARD_PATH) return json(200, boardDetail(myRole));
    if (method === 'GET' && path === MEMBERS_PATH) return json(200, members);
    if (method === 'POST' && path === MEMBERS_PATH) {
      const { email, role } = body as { email: string; role: BoardRole };
      return email === 'lena@example.com'
        ? json(201, { id: 'user-3', name: 'Лена', email, role })
        : json(404, { message: 'No registered user with this email' });
    }
    if (method === 'PATCH' && path === `${MEMBERS_PATH}/user-2`) {
      const { role } = body as { role: BoardRole };
      return json(200, { ...member('user-2', 'Марат', 'editor'), role });
    }
    if (method === 'DELETE') {
      left ||= path === `${MEMBERS_PATH}/${testUser.id}`;
      return new Response(null, { status: 204 });
    }
    return json(404, { message: 'Not found' });
  });
  return { api, ...renderApp(BOARD_PATH, api.fetch) };
}

async function openMembers() {
  fireEvent.click(await screen.findByRole('button', { name: 'Участники' }));
  const dialog = await screen.findByRole('dialog', { name: 'Участники доски' });
  await within(dialog).findByRole('list', { name: 'Участники' });
  return dialog;
}

describe('участники доски', () => {
  it('показывает список с ролями; фокус в окне, Escape закрывает и возвращает фокус', async () => {
    renderBoard('editor');
    const dialog = await openMembers();

    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(dialog.contains(document.activeElement)).toBe(true);

    const rows = within(within(dialog).getByRole('list', { name: 'Участники' })).getAllByRole(
      'listitem',
    );
    expect(rows.map((row) => row.textContent)).toEqual([
      expect.stringMatching(/Аня \(вы\).*anya@example\.com.*Редактор/),
      expect.stringMatching(/Марат.*user-2@example\.com.*Владелец/),
    ]);

    fireEvent.keyDown(dialog, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Участники' }));
  });

  it('owner добавляет участника по email с выбранной ролью', async () => {
    const { api } = renderBoard('owner');
    const dialog = await openMembers();

    fireEvent.change(within(dialog).getByLabelText('Email пользователя'), {
      target: { value: 'lena@example.com' },
    });
    fireEvent.change(within(dialog).getByLabelText('Роль'), { target: { value: 'viewer' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Добавить' }));

    expect(await within(dialog).findByText('Лена')).toBeInTheDocument();
    expect(api.requests.find((r) => r.method === 'POST' && r.path === MEMBERS_PATH)?.body).toEqual({
      email: 'lena@example.com',
      role: 'viewer',
    });
    expect(within(dialog).getByLabelText('Email пользователя')).toHaveValue('');
    expect(within(dialog).getByLabelText('Роль участника Лена')).toHaveValue('viewer');
  });

  it('несуществующий email: понятная ошибка по-русски', async () => {
    renderBoard('owner');
    const dialog = await openMembers();

    fireEvent.change(within(dialog).getByLabelText('Email пользователя'), {
      target: { value: 'ghost@example.com' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Добавить' }));

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'Пользователь с таким email не найден. Попросите его сначала зарегистрироваться.',
    );
  });

  it('owner меняет роль участника; свою роль единственного владельца сменить нельзя', async () => {
    const { api } = renderBoard('owner');
    const dialog = await openMembers();

    expect(within(dialog).getByLabelText(`Роль участника ${testUser.name}`)).toBeDisabled();
    expect(
      within(dialog).queryByRole('button', { name: `Удалить участника ${testUser.name}` }),
    ).not.toBeInTheDocument();
    expect(
      within(dialog).queryByRole('button', { name: 'Покинуть доску' }),
    ).not.toBeInTheDocument();

    fireEvent.change(within(dialog).getByLabelText('Роль участника Марат'), {
      target: { value: 'viewer' },
    });
    await waitFor(() =>
      expect(within(dialog).getByLabelText('Роль участника Марат')).toHaveValue('viewer'),
    );
    expect(api.requests.find((r) => r.method === 'PATCH')?.body).toEqual({ role: 'viewer' });

    fireEvent.click(within(dialog).getByRole('button', { name: 'Удалить участника Марат' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Да, удалить' }));
    await waitFor(() => expect(within(dialog).queryByText('Марат')).not.toBeInTheDocument());
    expect(api.count('DELETE', `${MEMBERS_PATH}/user-2`)).toBe(1);
  });

  it.each(['editor', 'viewer'] as const)('%s видит список только для чтения', async (role) => {
    renderBoard(role);
    const dialog = await openMembers();

    expect(
      within(dialog).queryByRole('form', { name: 'Добавить участника' }),
    ).not.toBeInTheDocument();
    expect(within(dialog).queryByLabelText('Email пользователя')).not.toBeInTheDocument();
    expect(within(dialog).queryByRole('combobox')).not.toBeInTheDocument();
    expect(
      within(dialog).queryByRole('button', { name: /Удалить участника/ }),
    ).not.toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Покинуть доску' })).toBeInTheDocument();
  });

  it('выход с доски после подтверждения ведёт на /boards', async () => {
    const { api, router } = renderBoard('viewer');
    const dialog = await openMembers();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Покинуть доску' }));
    expect(api.count('DELETE', `${MEMBERS_PATH}/${testUser.id}`)).toBe(0);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Да, выйти' }));

    await waitFor(() => expect(router.state.location.pathname).toBe('/boards'));
    expect(api.count('DELETE', `${MEMBERS_PATH}/${testUser.id}`)).toBe(1);
    const list = await screen.findByRole('list', { name: 'Ваши доски' });
    expect(within(list).queryByText('Портфолио')).not.toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});
