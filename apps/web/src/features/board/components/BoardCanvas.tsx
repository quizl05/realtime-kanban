import { useState } from 'react';
import type { BoardDetail } from '../../../api/types';
import { TitleForm } from '../../../components/TitleForm';
import { boardErrorMessage } from '../error-message';
import { canEditBoard } from '../permissions';
import { useCreateColumn } from '../queries';
import { BoardColumn } from './BoardColumn';

/** Горизонтально прокручиваемая область с колонками доски */
export function BoardCanvas({ board }: { board: BoardDetail }) {
  const canEdit = canEditBoard(board.role);

  return (
    <main className="flex-1 overflow-x-auto">
      <div className="relative flex w-max items-start px-6 pt-6 pb-40">
        {board.columns.map((column) => (
          <BoardColumn key={column.id} boardId={board.id} column={column} canEdit={canEdit} />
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
