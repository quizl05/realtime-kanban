import { type RefObject, useEffect, useState } from 'react';
import type { Card } from '../../../api/types';
import { useAuth } from '../../../auth/AuthProvider';
import { Button } from '../../../components/Button';
import { Dialog } from '../../../components/Dialog';
import { FormError } from '../../../components/FormError';
import { TitleForm } from '../../../components/TitleForm';
import { PresenceStack } from '../../board/components/PresenceStack';
import { presenceView } from '../../board/presence';
import { useBoardActions } from '../../board/queries';
import { useConnectivity } from '../../../offline/connectivity';
import { useAwarenessUsers } from '../use-awareness-users';
import { type CollabStatus, useCollabSession } from '../use-collab-session';
import { DescriptionEditor } from './DescriptionEditor';

const statusView: Record<CollabStatus, { label: string; dot: string }> = {
  connecting: { label: 'Подключение…', dot: 'bg-accent-400' },
  connected: { label: 'Подключено', dot: 'bg-accent' },
  reconnecting: { label: 'Переподключение…', dot: 'bg-danger' },
  error: { label: 'Ошибка соединения', dot: 'bg-danger' },
};

interface CardPanelProps {
  boardId: string;
  card: Card;
  /** Можно ли менять карточку по роли на доске (owner, editor) */
  canEdit: boolean;
  onClose: () => void;
  /** Карточки нет или к ней больше нет доступа: панель закрывается с сообщением */
  onGone: (message: string) => void;
  returnFocusRef: RefObject<HTMLElement | null>;
  /**
   * Создание карточки ещё в офлайн-очереди: на сервере её пока нет, и коллаб-сервер ответил бы
   * not-found (а это удаление локального описания). Описание откроется после отправки
   */
  unsent?: boolean;
}

/** Название карточки и его правка (через офлайн-очередь) */
function CardTitleEditor({ boardId, card }: { boardId: string; card: Card }) {
  const [renaming, setRenaming] = useState(false);
  const actions = useBoardActions(boardId);
  const closeEditor = () => setRenaming(false);

  return renaming ? (
    <TitleForm
      label="Название карточки"
      submitLabel="Сохранить"
      defaultValue={card.title}
      pending={false}
      offline
      onCancel={closeEditor}
      onSubmit={(title) => {
        if (title !== card.title) actions.renameCard(card, title);
        closeEditor();
      }}
    />
  ) : (
    <div>
      <Button variant="ghost" size="sm" onClick={() => setRenaming(true)}>
        Изменить название
      </Button>
    </div>
  );
}

/** Панель карточки: название, совместно редактируемое описание и кто сейчас в карточке */
export function CardPanel({ unsent = false, ...props }: CardPanelProps) {
  if (!unsent) return <CollabCardPanel {...props} />;
  const { boardId, card, canEdit, onClose, returnFocusRef } = props;
  return (
    <Dialog title={card.title} onClose={onClose} returnFocusRef={returnFocusRef} wide>
      {canEdit && <CardTitleEditor boardId={boardId} card={card} />}
      <section aria-labelledby="card-description-heading" className="flex flex-col gap-2">
        <h3 id="card-description-heading" className="text-[13px] font-semibold text-neutral-700">
          Описание
        </h3>
        <p className="text-sm text-neutral-700">
          Карточка ещё не отправлена на сервер. Описание можно будет редактировать, когда она
          синхронизируется.
        </p>
      </section>
    </Dialog>
  );
}

function CollabCardPanel({
  boardId,
  card,
  canEdit,
  onClose,
  onGone,
  returnFocusRef,
}: Omit<CardPanelProps, 'unsent'>) {
  const { state } = useAuth();
  const meId = state.status === 'authenticated' ? state.user.id : null;
  const {
    session,
    status,
    error,
    loaded,
    localReady,
    scope,
    user,
    unsynced,
    notice,
    dismissNotice,
  } = useCollabSession(card.id, {
    boardId,
    canEdit,
    onGone: () => onGone('Карточки больше нет или у вас нет к ней доступа.'),
  });
  const { online, setCardStatus } = useConnectivity();

  // Статус провайдера карточки — один из трёх источников общего индикатора
  useEffect(() => {
    setCardStatus(status);
  }, [status, setCardStatus]);
  useEffect(() => () => setCardStatus(null), [setCardStatus]);
  const viewers = useAwarenessUsers(session?.provider.awareness);
  const presence = presenceView(viewers, meId, 'в карточке');

  // Писать можно, только если роль позволяет и сервер не выдал соединение только для чтения
  // Офлайн editor пишет в локальную копию: Yjs сольёт правки с сервером при подключении
  const editable = canEdit && scope !== 'readonly' && notice === null;
  const view = online
    ? statusView[status]
    : { label: 'Нет соединения · правки сохраняются на устройстве', dot: 'bg-danger' };

  return (
    <Dialog title={card.title} onClose={onClose} returnFocusRef={returnFocusRef} wide>
      <div className="flex flex-wrap items-center gap-4">
        <div role="status" className="flex items-center gap-2 text-[13px] text-neutral-700">
          <span className={`size-2 rounded-full ${view.dot}`} />
          {view.label}
        </div>
        {unsynced > 0 && (
          <span className="rounded-chip border border-danger/45 bg-danger/12 px-2 py-0.5 text-[11px] text-danger-soft">
            Не синхронизировано
          </span>
        )}
        <div className="flex-1" />
        <div className="flex items-center gap-2 text-[13px] text-neutral-700">
          <span>Сейчас в карточке</span>
          <PresenceStack
            presence={presence.presence}
            users={presence.users}
            label="Сейчас в карточке"
          />
        </div>
      </div>

      {canEdit && <CardTitleEditor boardId={boardId} card={card} />}

      <section aria-labelledby="card-description-heading" className="flex flex-col gap-2">
        <h3 id="card-description-heading" className="text-[13px] font-semibold text-neutral-700">
          Описание
          {!editable && <span className="font-normal"> · только чтение</span>}
        </h3>
        {notice && (
          <div
            role="alert"
            className="flex items-start gap-3 rounded-group border border-danger/45 bg-danger/12 px-3 py-2.5 text-sm text-danger-soft"
          >
            <p className="flex-1">{notice}</p>
            <Button variant="ghost" size="sm" onClick={dismissNotice}>
              Понятно
            </Button>
          </div>
        )}
        {error && <FormError message={error} />}
        {!loaded &&
          (localReady && !online ? (
            <p className="text-sm text-neutral-700">
              Описание этой карточки ещё не сохранено на устройстве. Оно загрузится, когда появится
              соединение.
            </p>
          ) : (
            <div
              role="status"
              aria-label="Загружаем описание"
              className="flex flex-col gap-2.5 py-2"
            >
              <span className="h-3.5 w-3/4 animate-pulse rounded-chip bg-neutral-200" />
              <span className="h-3.5 w-full animate-pulse rounded-chip bg-neutral-200" />
              <span className="h-3.5 w-2/3 animate-pulse rounded-chip bg-neutral-200" />
            </div>
          ))}
        {session && loaded && (
          <DescriptionEditor session={session} user={user} editable={editable} />
        )}
      </section>
    </Dialog>
  );
}

export default CardPanel;
