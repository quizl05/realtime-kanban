import { onlineManager } from '@tanstack/react-query';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import type { BoardRole } from '../../api/types';
import { ydocName } from '../../offline/offline-store';
import { createFakeFetch, json, session, testUser } from '../../test/fake-api';
import { boardDetail, ids } from '../../test/fake-boards';
import { createFakeCollab } from '../../test/fake-collab';
import { createFakeRealtime } from '../../test/fake-realtime';
import { createTestOfflineStore, renderApp } from '../../test/render-app';
import { DESCRIPTION_FIELD } from './components/DescriptionEditor';
import { LOST_WRITE_ACCESS } from './use-collab-session';

const BOARD_PATH = `/boards/${ids.board}`;
const LOCAL_DOC = ydocName(testUser.id, ids.auth);

let onLineSpy: ReturnType<typeof vi.spyOn> | null = null;
function setBrowserOnline(online: boolean) {
  onLineSpy ??= vi.spyOn(navigator, 'onLine', 'get');
  onLineSpy.mockReturnValue(online);
  act(() => {
    window.dispatchEvent(new Event(online ? 'online' : 'offline'));
  });
}
afterEach(() => {
  onLineSpy?.mockRestore();
  onLineSpy = null;
  onlineManager.setOnline(true);
});

/** Состояние Yjs с абзацем текста в поле описания, как его сохранил бы y-indexeddb */
function descriptionUpdate(text: string): Uint8Array {
  const doc = new Y.Doc();
  const paragraph = new Y.XmlElement('paragraph');
  paragraph.insert(0, [new Y.XmlText(text)]);
  doc.getXmlFragment(DESCRIPTION_FIELD).insert(0, [paragraph]);
  return Y.encodeStateAsUpdate(doc);
}

async function openCard({ role = 'editor' as BoardRole } = {}) {
  const api = createFakeFetch(({ method, path }) => {
    if (path === '/auth/refresh') return json(200, session('token'));
    if (method === 'GET' && path === BOARD_PATH) return json(200, boardDetail(role));
    if (method === 'GET' && path === '/boards') return json(200, []);
    return json(404, {});
  });
  const realtime = createFakeRealtime();
  const collab = createFakeCollab();
  const offline = createTestOfflineStore();
  const app = renderApp(BOARD_PATH, api.fetch, realtime, collab, offline);
  await screen.findByRole('article', { name: 'Авторизация' });
  const open = async () => {
    fireEvent.click(screen.getByRole('article', { name: 'Авторизация' }));
    // Панель грузится лениво: первая загрузка чанка под нагрузкой бывает дольше секунды
    return screen.findByRole('dialog', { name: 'Авторизация' }, { timeout: 5000 });
  };
  return { ...app, open };
}

describe('описание карточки офлайн (y-indexeddb)', () => {
  it('открывается из локальной копии сразу, без сервера', async () => {
    const { collab, open } = await openCard();
    collab.savedLocally.set(LOCAL_DOC, descriptionUpdate('Записано офлайн'));
    setBrowserOnline(false);

    const dialog = await open();

    const editor = await within(dialog).findByRole('textbox', { name: 'Описание карточки' });
    expect(editor).toHaveTextContent('Записано офлайн');
    // Офлайн editor пишет в локальную копию
    expect(editor).toHaveAttribute('contenteditable', 'true');
    expect(
      within(dialog).queryByRole('status', { name: 'Загружаем описание' }),
    ).not.toBeInTheDocument();
    expect(collab.persistences[0]?.name).toBe(LOCAL_DOC);
  });

  it('пустая локальная копия — это ещё не «пустое описание»: ждём сервер', async () => {
    const { collab, open } = await openCard();
    const dialog = await open();

    expect(
      await within(dialog).findByRole('status', { name: 'Загружаем описание' }),
    ).toBeInTheDocument();
    expect(within(dialog).queryByRole('textbox')).not.toBeInTheDocument();

    await collab.last().connect();
    expect(within(dialog).getByRole('textbox', { name: 'Описание карточки' })).toBeInTheDocument();
  });

  it('без сети и без локальной копии объясняет, что описание загрузится позже', async () => {
    const { open } = await openCard();
    setBrowserOnline(false);
    const dialog = await open();

    expect(
      await within(dialog).findByText(/Описание этой карточки ещё не сохранено на устройстве/),
    ).toBeInTheDocument();
    expect(
      within(dialog).getByText('Нет соединения · правки сохраняются на устройстве'),
    ).toBeInTheDocument();
  });

  it('«Не синхронизировано», пока у провайдера есть неподтверждённые правки', async () => {
    const { collab, open } = await openCard();
    const dialog = await open();
    await collab.last().connect();

    await collab.last().emit('unsyncedChanges', { number: 2 });
    expect(within(dialog).getByText('Не синхронизировано')).toBeInTheDocument();

    await collab.last().emit('unsyncedChanges', { number: 0 });
    expect(within(dialog).queryByText('Не синхронизировано')).not.toBeInTheDocument();
  });

  it('закрытие панели уничтожает и провайдер, и локальную персистентность', async () => {
    const { collab, open } = await openCard();
    const dialog = await open();

    fireEvent.keyDown(dialog, { key: 'Escape' });

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(collab.last().destroyed).toBe(true);
    expect(collab.persistences[0]?.destroyed).toBe(true);
    expect(collab.persistences[0]?.cleared).toBe(false);
  });
});

describe('права пропали, пока были офлайн', () => {
  it('офлайн-правки есть, сервер пускает только читать: уведомление, режим чтения, локальная копия очищена', async () => {
    const { collab, offline, open } = await openCard();
    collab.savedLocally.set(LOCAL_DOC, descriptionUpdate('Правка офлайн'));
    const dialog = await open();
    const first = collab.last();
    await within(dialog).findByRole('textbox', { name: 'Описание карточки' });
    // Правки ждут отправки
    await first.emit('unsyncedChanges', { number: 1 });

    // Подключились, а нас понизили до viewer
    await first.emit('status', { status: 'connected' });
    await first.emit('authenticated', { scope: 'readonly' });

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(LOST_WRITE_ACCESS);
    expect(collab.persistences[0]?.cleared).toBe(true);
    await waitFor(() => expect(offline.deletedDatabases).toContain(LOCAL_DOC));
    // Документ открыт заново с чистого листа, уже без локальных правок
    await waitFor(() => expect(collab.providers).toHaveLength(2));
    expect(first.destroyed).toBe(true);
    expect(collab.savedLocally.has(LOCAL_DOC)).toBe(false);

    await collab.last().connect('readonly');
    const editor = within(dialog).getByRole('textbox', { name: 'Описание карточки' });
    expect(editor).toHaveAttribute('contenteditable', 'false');
    expect(editor).not.toHaveTextContent('Правка офлайн');
    expect(within(dialog).queryByRole('toolbar')).not.toBeInTheDocument();
  });

  it('правки остались с прошлого раза (вкладку закрыли офлайн): тоже уведомление и очистка', async () => {
    const { collab, offline, open } = await openCard();
    await offline.store.registerDoc(testUser.id, ids.auth, ids.board);
    await offline.store.setDocDirty(testUser.id, ids.auth, true);
    const dialog = await open();
    await waitFor(() => expect(collab.providers).toHaveLength(1));

    await collab.last().emit('authenticated', { scope: 'readonly' });

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(LOST_WRITE_ACCESS);
    await waitFor(() => expect(offline.deletedDatabases).toContain(LOCAL_DOC));
  });

  it('viewer без офлайн-правок просто читает, без уведомлений', async () => {
    const { collab, offline, open } = await openCard({ role: 'viewer' });
    const dialog = await open();

    await collab.last().connect('readonly');

    expect(within(dialog).queryByRole('alert')).not.toBeInTheDocument();
    expect(offline.deletedDatabases).toEqual([]);
    expect(collab.providers).toHaveLength(1);
  });

  it('удалили из доски: выход на /boards и офлайн-копии описаний этой доски удаляются', async () => {
    const { realtime, offline, router } = await openCard();
    await offline.store.registerDoc(testUser.id, ids.auth, ids.board);
    await offline.store.registerDoc(testUser.id, 'other-card', 'other-board');
    await realtime.connect();

    await realtime.emit('members:changed', {
      boardId: ids.board,
      version: 6,
      actorId: 'user-2',
      originClientId: 'other-tab',
      change: 'removed',
      member: { ...testUser, role: 'editor' },
    });

    await waitFor(() => expect(router.state.location.pathname).toBe('/boards'));
    await waitFor(() => expect(offline.deletedDatabases).toEqual([LOCAL_DOC]));
  });
});
