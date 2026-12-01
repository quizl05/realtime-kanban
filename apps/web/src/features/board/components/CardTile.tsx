import { useState } from 'react';
import type { Card } from '../../../api/types';
import { Button } from '../../../components/Button';
import { ConfirmDelete } from '../../../components/ConfirmDelete';
import { FormError } from '../../../components/FormError';
import { TitleForm } from '../../../components/TitleForm';
import { boardErrorMessage } from '../error-message';
import { useDeleteCard, useRenameCard } from '../queries';

interface CardTileProps {
  boardId: string;
  card: Card;
  canEdit: boolean;
}

export function CardTile({ boardId, card, canEdit }: CardTileProps) {
  const [editing, setEditing] = useState(false);
  const rename = useRenameCard(boardId);
  const remove = useDeleteCard(boardId);

  const closeEditor = () => {
    rename.reset();
    setEditing(false);
  };

  const onRename = (title: string) => {
    if (title === card.title) return closeEditor();
    rename.mutate({ cardId: card.id, title }, { onSuccess: closeEditor });
  };

  return (
    <article
      aria-label={card.title}
      className="relative flex animate-rise flex-col gap-2.5 rounded-card border border-divider bg-surface bg-linear-to-b from-accent-100/40 to-transparent p-4 transition duration-300 ease-[cubic-bezier(.2,.8,.2,1)] hover:border-accent/55 hover:shadow-card-hover"
    >
      {editing ? (
        <TitleForm
          label="Название карточки"
          submitLabel="Сохранить"
          defaultValue={card.title}
          pending={rename.isPending}
          error={rename.isError ? boardErrorMessage(rename.error) : null}
          onSubmit={onRename}
          onCancel={closeEditor}
        />
      ) : (
        <h3 className="text-[15px] leading-[1.3] font-semibold text-pretty break-words">
          {card.title}
        </h3>
      )}

      {canEdit && !editing && (
        <div className="-mx-1 -mb-1 flex flex-wrap items-center gap-1">
          <Button
            variant="ghost"
            size="sm"
            aria-label={`Изменить карточку «${card.title}»`}
            onClick={() => setEditing(true)}
          >
            Изменить
          </Button>
          <ConfirmDelete
            label={`Удалить карточку «${card.title}»`}
            question="Удалить карточку? Это действие нельзя отменить."
            pending={remove.isPending}
            onConfirm={() => remove.mutate(card.id)}
          />
        </div>
      )}
      {remove.isError && <FormError message={boardErrorMessage(remove.error)} />}
    </article>
  );
}
