import { useState } from 'react';
import { Button } from './Button';

interface ConfirmDeleteProps {
  /** Доступное имя кнопки, например «Удалить карточку «Логин»» */
  label: string;
  /** Вопрос подтверждения */
  question: string;
  pending: boolean;
  onConfirm: () => void;
}

/** Кнопка «Удалить», которая сначала спрашивает подтверждение прямо на месте */
export function ConfirmDelete({ label, question, pending, onConfirm }: ConfirmDeleteProps) {
  const [asking, setAsking] = useState(false);

  if (!asking) {
    return (
      <Button variant="ghost" size="sm" aria-label={label} onClick={() => setAsking(true)}>
        Удалить
      </Button>
    );
  }

  return (
    <div
      role="group"
      aria-label={question}
      className="flex w-full flex-col gap-2 rounded-group border border-danger/45 bg-danger/12 p-2.5"
    >
      <p className="text-[13px] text-danger-soft">{question}</p>
      <div className="flex gap-2">
        <Button variant="danger" size="sm" onClick={onConfirm} disabled={pending}>
          {pending ? 'Удаляем…' : 'Да, удалить'}
        </Button>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => setAsking(false)}
          disabled={pending}
          autoFocus
        >
          Отмена
        </Button>
      </div>
    </div>
  );
}
