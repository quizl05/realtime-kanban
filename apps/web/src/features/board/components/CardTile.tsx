import { useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { type MouseEvent, useState } from 'react';
import type { Card } from '../../../api/types';
import { Button } from '../../../components/Button';
import { ConfirmDelete } from '../../../components/ConfirmDelete';
import { TitleForm } from '../../../components/TitleForm';
import { useBoardActions } from '../queries';

const cardSurface =
  'flex flex-col gap-2.5 rounded-card border border-divider bg-surface bg-linear-to-b from-accent-100/40 to-transparent p-4';

interface CardTileProps {
  boardId: string;
  card: Card;
  canEdit: boolean;
  /** Создание или изменение ещё не отправлено на сервер */
  pending?: boolean;
  /** Открыть панель карточки; element — куда вернуть фокус после закрытия */
  onOpen?: (cardId: string, element: HTMLElement) => void;
}

/** Клики по кнопкам, полям и подтверждению внутри карточки панель не открывают */
const INTERACTIVE = 'button, a, input, textarea, select, form, [role="group"]';

export function CardTile({ boardId, card, canEdit, pending = false, onOpen }: CardTileProps) {
  const [editing, setEditing] = useState(false);
  const actions = useBoardActions(boardId);

  // Во время редактирования перенос выключен, чтобы выделение текста в поле не тащило карточку
  const draggable = canEdit && !editing;
  const {
    setNodeRef,
    setActivatorNodeRef,
    attributes,
    listeners,
    transform,
    transition,
    isDragging,
  } = useSortable({
    id: card.id,
    disabled: !draggable,
    attributes: { roleDescription: 'перетаскиваемая карточка' },
  });

  const closeEditor = () => setEditing(false);

  const onRename = (title: string) => {
    if (title !== card.title) actions.renameCard(card, title);
    closeEditor();
  };

  return (
    // Обёртка двигается по transform от dnd-kit; у самой карточки своя анимация появления,
    // а animation с fill-mode перебила бы инлайновый transform
    <div
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={isDragging ? 'opacity-35' : undefined}
    >
      <article
        aria-label={card.title}
        data-card-id={card.id}
        onClick={(event: MouseEvent<HTMLElement>) => {
          if (editing || (event.target as HTMLElement).closest(INTERACTIVE)) return;
          onOpen?.(card.id, event.currentTarget);
        }}
        // Активатор переноса — сама карточка. Клавиши на вложенных кнопках и полях
        // перенос не запускают: dnd-kit сравнивает event.target с активатором
        {...(draggable
          ? { ref: setActivatorNodeRef, ...attributes, ...listeners, role: 'article' }
          : {})}
        className={`relative animate-rise transition duration-300 ease-[cubic-bezier(.2,.8,.2,1)] hover:border-accent/55 hover:shadow-card-hover focus-visible:border-accent focus-visible:outline-none ${cardSurface} ${
          draggable ? 'cursor-grab touch-manipulation active:cursor-grabbing' : ''
        }`}
      >
        {pending && (
          // Едва заметная отметка: изменение ещё не дошло до сервера
          <span
            role="img"
            aria-label="Не отправлено на сервер"
            title="Изменение ещё не отправлено на сервер"
            className="absolute top-2.5 right-2.5 size-1.5 rounded-full bg-accent-400 opacity-70"
          />
        )}
        {editing ? (
          <TitleForm
            label="Название карточки"
            submitLabel="Сохранить"
            defaultValue={card.title}
            pending={false}
            offline
            onSubmit={onRename}
            onCancel={closeEditor}
          />
        ) : (
          <h3 className="text-[15px] leading-[1.3] font-semibold text-pretty break-words">
            {/* Кнопка-название: открывает панель и с клавиатуры (Enter на самой карточке берёт её для переноса) */}
            <button
              type="button"
              aria-label={`Открыть карточку «${card.title}»`}
              onClick={(event) => {
                const article = event.currentTarget.closest<HTMLElement>('article');
                if (article) onOpen?.(card.id, article);
              }}
              className="cursor-pointer rounded-chip text-left hover:text-accent-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
            >
              {card.title}
            </button>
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
              pending={false}
              offline
              onConfirm={() => actions.deleteCard(card)}
            />
          </div>
        )}
      </article>
    </div>
  );
}

/** Карточка под курсором (DragOverlay): только вид, без кнопок */
export function CardPreview({ title }: { title: string }) {
  return (
    <div
      aria-hidden
      className={`${cardSurface} cursor-grabbing border-accent/55 shadow-card-hover`}
    >
      <h3 className="text-[15px] leading-[1.3] font-semibold text-pretty break-words">{title}</h3>
    </div>
  );
}
