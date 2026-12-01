import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { BoardRole } from '../../api/types';
import { createFakeFetch, json, session, testUser } from '../../test/fake-api';
import { boardDetail, ids } from '../../test/fake-boards';
import { createFakeCollab } from '../../test/fake-collab';
import { createFakeRealtime } from '../../test/fake-realtime';
import { renderApp } from '../../test/render-app';

const BOARD_PATH = `/boards/${ids.board}`;
const MARAT = { id: 'user-2', name: 'Марат Галиев', color: 'var(--color-avatar-2)' };

/** Доска открыта; /auth/refresh каждый раз выдаёт новый токен: token-1, token-2… */
async function openBoard({
  role = 'owner' as BoardRole,
  path = BOARD_PATH,
  refreshFails = false,
} = {}) {
  let refreshes = 0;
  const api = createFakeFetch(({ method, path: apiPath }) => {
    if (apiPath === '/auth/refresh') {
      refreshes += 1;
      if (refreshFails && refreshes > 1) return json(401, { message: 'Unauthorized' });
      return json(200, session(`token-${refreshes}`));
    }
    if (method === 'GET' && apiPath === BOARD_PATH) return json(200, boardDetail(role));
    if (method === 'GET' && apiPath === '/boards') return json(200, []);
    return json(404, { message: 'Not found' });
  });
  const realtime = createFakeRealtime();
  const collab = createFakeCollab();
  const app = renderApp(path, api.fetch, realtime, collab);
  await screen.findByRole('region', { name: 'Бэклог' });
  return { api, ...app };
}

const card = (name: string) => screen.getByRole('article', { name });
// Панель грузится лениво: первая загрузка чанка под нагрузкой бывает дольше секунды
const panel = () => screen.findByRole('dialog', { name: 'Авторизация' }, { timeout: 5000 });

async function openByClick() {
  fireEvent.click(card('Авторизация'));
  return panel();
}

describe('панель карточки', () => {
  it('открывается по клику, ставит ?card= и подключается к документу card:<id>', async () => {
    const { router, collab } = await openBoard();

    const dialog = await openByClick();
    expect(router.state.location.search).toBe(`?card=${ids.auth}`);
    expect(collab.providers).toHaveLength(1);
    expect(collab.last().name).toBe(`card:${ids.auth}`);
    // Токен берётся из памяти в момент подключения
    expect(collab.last().token()).toBe('token-1');

    // До первой синхронизации — скелетон и «Подключение…»
    expect(within(dialog).getByRole('status', { name: 'Загружаем описание' })).toBeInTheDocument();
    expect(within(dialog).getByText('Подключение…')).toBeInTheDocument();

    await collab.last().connect();
    expect(
      within(dialog).queryByRole('status', { name: 'Загружаем описание' }),
    ).not.toBeInTheDocument();
    expect(within(dialog).getByText('Подключено')).toBeInTheDocument();
    const editor = within(dialog).getByRole('textbox', { name: 'Описание карточки' });
    expect(editor).toHaveAttribute('aria-multiline', 'true');
    expect(editor).toHaveAttribute('contenteditable', 'true');

    const toolbar = within(dialog).getByRole('toolbar', { name: 'Форматирование описания' });
    const names = within(toolbar)
      .getAllByRole('button')
      .map((b) => [b.getAttribute('aria-label'), b.getAttribute('aria-pressed')]);
    expect(names).toEqual([
      ['Жирный', 'false'],
      ['Курсив', 'false'],
      ['Заголовок', 'false'],
      ['Маркированный список', 'false'],
      ['Нумерованный список', 'false'],
      ['Цитата', 'false'],
      ['Код', 'false'],
    ]);
  });

  it('по ссылке с ?card= открывается сразу', async () => {
    const { collab } = await openBoard({ path: `${BOARD_PATH}?card=${ids.auth}` });

    expect(await panel()).toBeInTheDocument();
    expect(collab.last().name).toBe(`card:${ids.auth}`);
  });

  it('Escape закрывает панель, уничтожает провайдер и возвращает фокус на карточку', async () => {
    const { router, collab } = await openBoard();
    const dialog = await openByClick();

    fireEvent.keyDown(dialog, { key: 'Escape' });

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(router.state.location.search).toBe('');
    expect(collab.last().destroyed).toBe(true);
    expect(document.activeElement).toBe(card('Авторизация'));
  });

  it('открыть и закрыть несколько раз: открытое соединение всегда одно', async () => {
    const { collab } = await openBoard();

    for (let i = 0; i < 3; i += 1) {
      const dialog = await openByClick();
      expect(collab.alive()).toHaveLength(1);
      fireEvent.click(within(dialog).getByRole('button', { name: 'Закрыть окно' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
      expect(collab.alive()).toHaveLength(0);
    }
    expect(collab.providers).toHaveLength(3);
  });

  it('клик после перетаскивания и клики по кнопкам карточки панель не открывают', async () => {
    await openBoard();
    const target = card('Авторизация');

    fireEvent.mouseDown(target, { button: 0, clientX: 10, clientY: 10 });
    fireEvent.mouseMove(document, { clientX: 10, clientY: 60 });
    expect(await screen.findByText(/Карточка «Авторизация» взята/)).toBeInTheDocument();
    fireEvent.mouseUp(document, { clientX: 10, clientY: 60 });
    // dnd-kit сам глушит клики ещё 50 мс после отпускания; ждём, чтобы проверить нашу защиту
    await new Promise((resolve) => setTimeout(resolve, 60));
    fireEvent.click(target);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    fireEvent.click(within(card('CRUD досок')).getByRole('button', { name: /Удалить карточку/ }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('с клавиатуры открывается кнопкой-названием', async () => {
    await openBoard();

    fireEvent.click(screen.getByRole('button', { name: 'Открыть карточку «Авторизация»' }));
    expect(await panel()).toBeInTheDocument();
  });

  it('viewer видит описание только для чтения и без панели форматирования', async () => {
    const { collab } = await openBoard({ role: 'viewer' });
    const dialog = await openByClick();
    await collab.last().connect('readonly');

    const editor = within(dialog).getByRole('textbox', { name: 'Описание карточки' });
    expect(editor).toHaveAttribute('contenteditable', 'false');
    expect(editor).toHaveAttribute('aria-readonly', 'true');
    expect(within(dialog).queryByRole('toolbar')).not.toBeInTheDocument();
    expect(
      within(dialog).queryByRole('button', { name: 'Изменить название' }),
    ).not.toBeInTheDocument();
  });

  it('сервер закрыл соединение из-за смены роли: переподключается, редактор становится только для чтения', async () => {
    const { collab } = await openBoard();
    const dialog = await openByClick();
    const provider = collab.last();
    await provider.connect();
    expect(within(dialog).getByRole('toolbar')).toBeInTheDocument();

    await provider.emit('close', { event: { code: 4403, reason: 'access-revoked' } });
    expect(within(dialog).getByText('Переподключение…')).toBeInTheDocument();
    expect(provider.sendToken).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(provider.startSync).toHaveBeenCalledTimes(1));

    await provider.emit('authenticated', { scope: 'readonly' });
    expect(within(dialog).queryByRole('toolbar')).not.toBeInTheDocument();
    expect(within(dialog).getByRole('textbox', { name: 'Описание карточки' })).toHaveAttribute(
      'contenteditable',
      'false',
    );
    expect(collab.providers).toHaveLength(1);
  });

  it('unauthorized: один раз обновляет сессию и отправляет свежий токен', async () => {
    const { api, collab } = await openBoard();
    const dialog = await openByClick();
    const provider = collab.last();
    expect(api.count('POST', '/auth/refresh')).toBe(1);

    await provider.emit('authenticationFailed', { reason: 'unauthorized' });
    await waitFor(() => expect(provider.sendToken).toHaveBeenCalledTimes(1));
    expect(api.count('POST', '/auth/refresh')).toBe(2);
    expect(provider.sentTokens).toEqual(['token-2']);

    // Новый токен тоже не приняли: больше не обновляем, показываем ошибку
    await provider.emit('authenticationFailed', { reason: 'unauthorized' });
    expect(api.count('POST', '/auth/refresh')).toBe(2);
    expect(provider.sendToken).toHaveBeenCalledTimes(1);
    expect(within(dialog).getByRole('alert')).toHaveTextContent('Сервер не принял вход');
    expect(within(dialog).getByText('Ошибка соединения')).toBeInTheDocument();
  });

  it('unauthorized и обновить сессию не вышло: сообщение без повторов', async () => {
    const { api, collab } = await openBoard({ refreshFails: true });
    const dialog = await openByClick();

    await collab.last().emit('authenticationFailed', { reason: 'unauthorized' });
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Сессия истекла');
    expect(collab.last().sendToken).not.toHaveBeenCalled();
    expect(api.count('POST', '/auth/refresh')).toBe(2);
  });

  it('not-found от сервера: панель закрывается с сообщением', async () => {
    const { collab } = await openBoard();
    await openByClick();

    await collab.last().emit('authenticationFailed', { reason: 'not-found' });

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Карточки больше нет или у вас нет к ней доступа.',
    );
    expect(collab.last().destroyed).toBe(true);
  });

  it('карточку удалили (card:deleted), пока панель открыта: закрывается с сообщением', async () => {
    const { realtime, collab, router } = await openBoard();
    await realtime.connect();
    await openByClick();

    await realtime.emit('card:deleted', {
      boardId: ids.board,
      version: 6,
      actorId: MARAT.id,
      originClientId: 'other-tab',
      cardId: ids.auth,
    });

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.getByRole('alert')).toHaveTextContent('Карточку «Авторизация» удалили.');
    expect(collab.last().destroyed).toBe(true);
    expect(router.state.location.search).toBe('');
  });

  it('ссылка на несуществующую карточку: сообщение вместо панели', async () => {
    const { collab } = await openBoard({ path: `${BOARD_PATH}?card=${ids.doing}` });

    expect(await screen.findByRole('alert')).toHaveTextContent('Карточка не найдена');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(collab.providers).toHaveLength(0);
  });

  it('«Сейчас в карточке»: себя публикует в awareness, две вкладки одного пользователя — один аватар', async () => {
    const { collab } = await openBoard();
    const dialog = await openByClick();
    const provider = collab.last();
    await provider.connect();

    // Своё имя и цвет из токенов темы
    expect(provider.awareness.getLocalState()?.user).toEqual({
      id: testUser.id,
      name: testUser.name,
      color: expect.stringMatching(/^var\(--color-avatar-[1-6]\)$/),
    });

    await provider.addRemoteClient(MARAT);
    await provider.addRemoteClient(MARAT);

    const list = within(dialog).getByRole('list', { name: 'Сейчас в карточке' });
    await waitFor(() => expect(within(list).getAllByRole('listitem')).toHaveLength(2));
    expect(within(list).getByTitle('Аня (вы) — в карточке')).toBeInTheDocument();
    expect(within(list).getByTitle('Марат Галиев — в карточке')).toBeInTheDocument();
  });
});
