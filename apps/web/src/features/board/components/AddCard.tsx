import { useState } from 'react';
import { Button } from '../../../components/Button';
import { TitleForm } from '../../../components/TitleForm';
import { useBoardActions } from '../queries';

interface AddCardProps {
  boardId: string;
  columnId: string;
  columnTitle: string;
}

/** «Добавить карточку» в конце колонки. После добавления форма остаётся открытой для следующей */
export function AddCard({ boardId, columnId, columnTitle }: AddCardProps) {
  const [open, setOpen] = useState(false);
  const [formKey, setFormKey] = useState(0);
  const actions = useBoardActions(boardId);

  const close = () => setOpen(false);

  if (!open) {
    return (
      <Button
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
      pending={false}
      offline
      onCancel={close}
      onSubmit={(title) => {
        actions.createCard(columnId, title);
        setFormKey((key) => key + 1);
      }}
    />
  );
}
