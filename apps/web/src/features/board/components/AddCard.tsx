import { useState } from 'react';
import { Button } from '../../../components/Button';
import { TitleForm } from '../../../components/TitleForm';
import { boardErrorMessage } from '../error-message';
import { useCreateCard } from '../queries';

interface AddCardProps {
  boardId: string;
  columnId: string;
  columnTitle: string;
}

/** «Добавить карточку» в конце колонки. После добавления форма остаётся открытой для следующей */
export function AddCard({ boardId, columnId, columnTitle }: AddCardProps) {
  const [open, setOpen] = useState(false);
  const [formKey, setFormKey] = useState(0);
  const create = useCreateCard(boardId);

  const close = () => {
    create.reset();
    setOpen(false);
  };

  if (!open) {
    return (
      <Button
        writes
        variant="ghost"
        aria-label={`Добавить карточку в колонку «${columnTitle}»`}
        onClick={() => setOpen(true)}
        className="w-full rounded-card border border-dashed border-divider py-2.5 text-left"
      >
        + Добавить карточку
      </Button>
    );
  }

  return (
    <TitleForm
      key={formKey}
      label="Название новой карточки"
      submitLabel="Добавить"
      pending={create.isPending}
      error={create.isError ? boardErrorMessage(create.error) : null}
      onCancel={close}
      onSubmit={(title) =>
        create.mutate({ columnId, title }, { onSuccess: () => setFormKey((key) => key + 1) })
      }
    />
  );
}
