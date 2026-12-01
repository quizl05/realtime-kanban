import { useDroppable } from '@dnd-kit/core';
import { SortableContext, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { useState } from 'react';
import type { ColumnWithCards } from '../../../api/types';
import { Button } from '../../../components/Button';
import { ConfirmDelete } from '../../../components/ConfirmDelete';
import { FormError } from '../../../components/FormError';
import { TitleForm } from '../../../components/TitleForm';
import { boardErrorMessage } from '../error-message';
import { useDeleteColumn, useRenameColumn } from '../queries';
import { AddCard } from './AddCard';
import { CardTile } from './CardTile';

interface BoardColumnProps {
  boardId: string;
  column: ColumnWithCards;
  canEdit: boolean;
  onOpenCard?: (cardId: string, element: HTMLElement) => void;
}

function cardsQuestion(count: number): string {
  if (count === 0) return 'Удалить пустую колонку?';
  return `Удалить колонку вместе с карточками (${count})? Это действие нельзя отменить.`;
}

export function BoardColumn({ boardId, column, canEdit, onOpenCard }: BoardColumnProps) {
  const headingId = `column-${column.id}`;
  const [renaming, setRenaming] = useState(false);
  const rename = useRenameColumn(boardId);
  const remove = useDeleteColumn(boardId);
  // Колонка тоже цель переноса: так карточку можно бросить в пустую колонку или под последнюю
  const { setNodeRef: setDropRef, isOver } = useDroppable({ id: column.id, disabled: !canEdit });
  const cardIds = column.cards.map((card) => card.id);

  const closeEditor = () => {
    rename.reset();
    setRenaming(false);
  };

  const onRename = (title: string) => {
    if (title === column.title) return closeEditor();
    rename.mutate({ columnId: column.id, title }, { onSuccess: closeEditor });
  };

  return (
    <section
      aria-labelledby={headingId}
      className="w-[300px] flex-none self-stretch border-r border-divider px-5"
    >
      <div className="flex flex-col gap-2 border-b border-accent-300 pb-3">
        {renaming ? (
          <>
            {/* Заголовок остаётся для доступного имени колонки, но визуально его заменяет форма */}
            <h2 id={headingId} className="sr-only">
              {column.title}
            </h2>
            <TitleForm
              label="Название колонки"
              submitLabel="Сохранить"
              defaultValue={column.title}
              pending={rename.isPending}
              error={rename.isError ? boardErrorMessage(rename.error) : null}
              onSubmit={onRename}
              onCancel={closeEditor}
            />
          </>
        ) : (
          <div className="flex items-baseline gap-2.5">
            <h2
              id={headingId}
              className="min-w-0 font-heading text-[17px] font-extrabold break-words"
            >
              {column.title}
            </h2>
            <span className="text-[13px] text-neutral-700">{column.cards.length}</span>
          </div>
        )}

        {canEdit && !renaming && (
          <div className="-mx-1 flex flex-wrap items-center gap-1">
            <Button
              writes
              variant="ghost"
              size="sm"
              aria-label={`Переименовать колонку «${column.title}»`}
              onClick={() => setRenaming(true)}
            >
              Переименовать
            </Button>
            <ConfirmDelete
              label={`Удалить колонку «${column.title}»`}
              question={cardsQuestion(column.cards.length)}
              pending={remove.isPending}
              onConfirm={() => remove.mutate(column.id)}
            />
          </div>
        )}
        {remove.isError && <FormError message={boardErrorMessage(remove.error)} />}
      </div>

      <div
        ref={setDropRef}
        className={`flex min-h-80 flex-col gap-3 rounded-card pt-4 pb-12 transition-colors ${
          isOver && column.cards.length === 0 ? 'bg-accent-100' : ''
        }`}
      >
        <SortableContext items={cardIds} strategy={verticalListSortingStrategy}>
          {column.cards.map((card) => (
            <CardTile
              key={card.id}
              boardId={boardId}
              card={card}
              canEdit={canEdit}
              {...(onOpenCard ? { onOpen: onOpenCard } : {})}
            />
          ))}
        </SortableContext>
        {column.cards.length === 0 && !canEdit && (
          <p className="text-[13px] text-neutral-600">Карточек нет</p>
        )}
        {canEdit && <AddCard boardId={boardId} columnId={column.id} columnTitle={column.title} />}
      </div>
    </section>
  );
}
