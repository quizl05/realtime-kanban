import {
  type Announcements,
  closestCorners,
  DndContext,
  type DragEndEvent,
  type DragOverEvent,
  DragOverlay,
  type DragStartEvent,
  KeyboardSensor,
  MouseSensor,
  TouchSensor,
  useSensor,
  useSensors,
} from '@dnd-kit/core';
import { sortableKeyboardCoordinates } from '@dnd-kit/sortable';
import { useEffect, useRef, useState } from 'react';
import type { BoardDetail, Card, ColumnWithCards } from '../../../api/types';
import { TitleForm } from '../../../components/TitleForm';
import { Toast } from '../../../components/Toast';
import { useWriteAccess } from '../../../offline/connectivity';
import { boardErrorMessage, moveErrorMessage } from '../error-message';
import { findColumnId, planCardMove, relocateCard } from '../move-card';
import { canEditBoard } from '../permissions';
import { useCreateColumn, useMoveCard } from '../queries';
import { BoardColumn } from './BoardColumn';
import { CardPreview } from './CardTile';

const screenReaderInstructions = {
  draggable:
    'Чтобы перенести карточку, нажмите пробел или Enter. Стрелки двигают её внутри колонки и между колонками, пробел или Enter отпускают, Escape отменяет перенос.',
};

/** Горизонтально прокручиваемая область с колонками доски и переносом карточек */
interface BoardCanvasProps {
  board: BoardDetail;
  /** Начало и конец перетаскивания: пока карточку тащат, realtime-события откладываются */
  onDraggingChange?: (dragging: boolean) => void;
  /** Открыть панель карточки */
  onOpenCard?: (cardId: string, element: HTMLElement) => void;
}

/** Сколько после конца перетаскивания клик по карточке ещё считается частью переноса */
const CLICK_AFTER_DRAG_MS = 300;

export function BoardCanvas({ board, onDraggingChange, onOpenCard }: BoardCanvasProps) {
  const canEdit = canEditBoard(board.role);
  // Без соединения перенос недоступен: он пишет через REST (очередь появится в Части B)
  const { canWrite } = useWriteAccess();
  const [moveError, setMoveError] = useState<string | null>(null);
  const move = useMoveCard(board.id, {
    onMoveError: (error) => setMoveError(moveErrorMessage(error)),
  });

  // Пока карточку тащат, порядок живёт локально; в кэш он попадает при отпускании
  const [activeCard, setActiveCard] = useState<Card | null>(null);
  const [dragColumns, setDragColumns] = useState<ColumnWithCards[] | null>(null);
  const columns = dragColumns ?? board.columns;

  // После отпускания держим локальный порядок, пока onMutate не переложит карточку в кэше:
  // иначе карточка на кадр прыгнет на старое место. Во время переноса кэш порядок не сбрасывает.
  const dragging = useRef(false);
  useEffect(() => {
    if (!dragging.current) setDragColumns(null);
  }, [board.columns]);

  // Небольшой порог: клик по карточке и кнопкам в ней не начинает перенос
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 6 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 200, tolerance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const cardTitle = (id: string | number) =>
    columns.flatMap((c) => c.cards).find((card) => card.id === id)?.title ?? 'без названия';
  const placeOf = (id: string | number) => {
    const columnId = findColumnId(columns, String(id));
    const column = columns.find((c) => c.id === columnId);
    if (!column) return 'вне колонок';
    const index = column.cards.findIndex((card) => card.id === id);
    return index >= 0
      ? `колонка «${column.title}», позиция ${index + 1} из ${column.cards.length}`
      : `колонка «${column.title}»`;
  };
  // Объявляем перенос только при смене места: иначе onDragOver над самой карточкой
  // сразу затрёт для скринридера сообщение «взята»
  const announcedPlace = useRef('');
  const announcements: Announcements = {
    onDragStart: ({ active }) => {
      announcedPlace.current = placeOf(active.id);
      return `Карточка «${cardTitle(active.id)}» взята, ${announcedPlace.current}.`;
    },
    onDragOver: ({ active, over }) => {
      const place = over ? placeOf(active.id) : 'вне колонок';
      if (place === announcedPlace.current) return undefined;
      announcedPlace.current = place;
      return `Карточка «${cardTitle(active.id)}»: ${place}.`;
    },
    onDragEnd: ({ active, over }) =>
      over
        ? `Карточка «${cardTitle(active.id)}» перенесена: ${placeOf(active.id)}.`
        : 'Карточка отпущена вне колонок и вернулась на место.',
    onDragCancel: () => 'Перенос отменён, карточка вернулась на место.',
  };

  const onDragStart = ({ active }: DragStartEvent) => {
    const card = board.columns.flatMap((c) => c.cards).find((c) => c.id === active.id);
    if (!card) return;
    dragging.current = true;
    onDraggingChange?.(true);
    setMoveError(null);
    setActiveCard(card);
    setDragColumns(board.columns);
  };

  // Между колонками карточку перекладываем сразу, чтобы целевая колонка раздвинулась под неё
  const onDragOver = ({ active, over }: DragOverEvent) => {
    if (!over) return;
    setDragColumns((current) => {
      if (!current) return current;
      const activeId = String(active.id);
      const overId = String(over.id);
      const from = findColumnId(current, activeId);
      const to = findColumnId(current, overId);
      if (!from || !to || from === to) return current;

      const target = current.find((c) => c.id === to);
      const overIndex = target?.cards.findIndex((card) => card.id === overId) ?? -1;
      if (overIndex < 0) return relocateCard(current, activeId, to, target?.cards.length ?? 0);
      const dragged = active.rect.current.translated;
      const below = dragged !== null && dragged.top > over.rect.top + over.rect.height / 2;
      return relocateCard(current, activeId, to, overIndex + (below ? 1 : 0));
    });
  };

  const lastDragEnd = useRef(0);
  const finish = () => {
    dragging.current = false;
    lastDragEnd.current = Date.now();
    setActiveCard(null);
  };

  // Отпущенная после переноса кнопка мыши даёт click: это не открытие карточки
  const openCard = (cardId: string, element: HTMLElement) => {
    if (dragging.current || Date.now() - lastDragEnd.current < CLICK_AFTER_DRAG_MS) return;
    onOpenCard?.(cardId, element);
  };

  const drop = ({ active, over }: DragEndEvent) => {
    finish();
    const current = dragColumns;
    if (!over || !current) return setDragColumns(null);

    const cardId = String(active.id);
    const columnId = findColumnId(current, cardId);
    const column = current.find((c) => c.id === columnId);
    if (!columnId || !column) return setDragColumns(null);

    // Внутри колонки встаём на место карточки, над которой отпустили
    let final = current;
    const overIndex = column.cards.findIndex((card) => card.id === over.id);
    if (overIndex >= 0 && over.id !== active.id) {
      final = relocateCard(current, cardId, columnId, overIndex);
    }
    const toIndex =
      final.find((c) => c.id === columnId)?.cards.findIndex((card) => card.id === cardId) ?? -1;

    const plan = planCardMove(board.columns, cardId, columnId, toIndex);
    if (!plan) return setDragColumns(null);
    setDragColumns(final);
    move.mutate(plan);
  };

  // О конце перетаскивания сообщаем уже после постановки переноса в очередь:
  // отложенные события применятся, только когда очередь опустеет
  const onDragEnd = (event: DragEndEvent) => {
    try {
      drop(event);
    } finally {
      onDraggingChange?.(false);
    }
  };

  const onDragCancel = () => {
    finish();
    setDragColumns(null);
    onDraggingChange?.(false);
  };

  return (
    <DndContext
      // Viewer не может переносить: без сенсоров перетаскивание не начнётся
      sensors={canEdit && canWrite ? sensors : []}
      collisionDetection={closestCorners}
      accessibility={{ announcements, screenReaderInstructions }}
      onDragStart={onDragStart}
      onDragOver={onDragOver}
      onDragEnd={onDragEnd}
      onDragCancel={onDragCancel}
    >
      <main className="flex-1 overflow-x-auto">
        <div className="relative flex w-max items-start px-6 pt-6 pb-40">
          {columns.map((column) => (
            <BoardColumn
              key={column.id}
              boardId={board.id}
              column={column}
              canEdit={canEdit}
              onOpenCard={openCard}
            />
          ))}
          {canEdit ? (
            <AddColumn boardId={board.id} first={board.columns.length === 0} />
          ) : (
            board.columns.length === 0 && (
              <p className="px-5 text-sm text-neutral-700">На доске пока нет колонок.</p>
            )
          )}
        </div>
      </main>

      <DragOverlay>{activeCard && <CardPreview title={activeCard.title} />}</DragOverlay>

      {moveError && <Toast message={moveError} onClose={() => setMoveError(null)} />}
    </DndContext>
  );
}

function AddColumn({ boardId, first }: { boardId: string; first: boolean }) {
  const [formKey, setFormKey] = useState(0);
  const create = useCreateColumn(boardId);

  return (
    <section aria-label="Новая колонка" className="flex w-[300px] flex-none flex-col gap-3 px-5">
      <h2 className="font-heading text-[17px] font-extrabold text-neutral-700">
        {first ? 'Добавьте первую колонку' : 'Новая колонка'}
      </h2>
      <TitleForm
        key={formKey}
        label="Название колонки"
        placeholder="Например, «В работе»"
        submitLabel="Добавить колонку"
        pending={create.isPending}
        error={create.isError ? boardErrorMessage(create.error) : null}
        onSubmit={(title) => create.mutate(title, { onSuccess: () => setFormKey((k) => k + 1) })}
      />
    </section>
  );
}
