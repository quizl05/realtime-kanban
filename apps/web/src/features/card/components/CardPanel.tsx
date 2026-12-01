import { type RefObject, useState } from 'react';
import type { Card } from '../../../api/types';
import { useAuth } from '../../../auth/AuthProvider';
import { Button } from '../../../components/Button';
import { Dialog } from '../../../components/Dialog';
import { FormError } from '../../../components/FormError';
import { TitleForm } from '../../../components/TitleForm';
import { PresenceStack } from '../../board/components/PresenceStack';
import { boardErrorMessage } from '../../board/error-message';
import { presenceView } from '../../board/presence';
import { useRenameCard } from '../../board/queries';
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
}

/** Панель карточки: название, совместно редактируемое описание и кто сейчас в карточке */
export function CardPanel({
  boardId,
  card,
  canEdit,
  onClose,
  onGone,
  returnFocusRef,
}: CardPanelProps) {
  const { state } = useAuth();
  const meId = state.status === 'authenticated' ? state.user.id : null;
  const { session, status, error, loaded, scope, user } = useCollabSession(card.id, {
    onGone: () => onGone('Карточки больше нет или у вас нет к ней доступа.'),
  });
  const viewers = useAwarenessUsers(session?.provider.awareness);
  const presence = presenceView(viewers, meId, 'в карточке');

  const [renaming, setRenaming] = useState(false);
  const rename = useRenameCard(boardId);
  const closeEditor = () => {
    rename.reset();
    setRenaming(false);
  };

  // Писать можно, только если роль позволяет и сервер не выдал соединение только для чтения
  const editable = canEdit && scope !== 'readonly';
  const view = statusView[status];

  return (
    <Dialog title={card.title} onClose={onClose} returnFocusRef={returnFocusRef} wide>
      <div className="flex flex-wrap items-center gap-4">
        <div role="status" className="flex items-center gap-2 text-[13px] text-neutral-700">
          <span className={`size-2 rounded-full ${view.dot}`} />
          {view.label}
        </div>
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

      {canEdit &&
        (renaming ? (
          <TitleForm
            label="Название карточки"
            submitLabel="Сохранить"
            defaultValue={card.title}
            pending={rename.isPending}
            error={rename.isError ? boardErrorMessage(rename.error) : null}
            onCancel={closeEditor}
            onSubmit={(title) =>
              title === card.title
                ? closeEditor()
                : rename.mutate({ cardId: card.id, title }, { onSuccess: closeEditor })
            }
          />
        ) : (
          <div>
            <Button variant="ghost" size="sm" onClick={() => setRenaming(true)}>
              Изменить название
            </Button>
          </div>
        ))}

      <section aria-labelledby="card-description-heading" className="flex flex-col gap-2">
        <h3 id="card-description-heading" className="text-[13px] font-semibold text-neutral-700">
          Описание
          {!editable && <span className="font-normal"> · только чтение</span>}
        </h3>
        {error && <FormError message={error} />}
        {session && (
          <DescriptionEditor session={session} user={user} editable={editable} loaded={loaded} />
        )}
      </section>
    </Dialog>
  );
}
