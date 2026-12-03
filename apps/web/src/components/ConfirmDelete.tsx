import { useState } from 'react';
import { Button } from './Button';

interface ConfirmDeleteProps {
  /** Доступное имя кнопки, например «Удалить карточку «Логин»» */
  label: string;
  /** Вопрос подтверждения */
  question: string;
  pending: boolean;
  onConfirm: () => void;
  /** Текст кнопки до подтверждения */
  triggerText?: string;
  /** Текст кнопки подтверждения */
  confirmText?: string;
  /** Вид кнопки до подтверждения */
  triggerVariant?: 'ghost' | 'secondary';
  disabled?: boolean;
  /** Удаление идёт через офлайн-очередь: доступно и без соединения */
  offline?: boolean;
}

/** Кнопка «Удалить», которая сначала спрашивает подтверждение прямо на месте */
export function ConfirmDelete({
  label,
  question,
  pending,
  onConfirm,
  triggerText = 'Удалить',
  confirmText = 'Да, удалить',
  triggerVariant = 'ghost',
  disabled = false,
  offline = false,
}: ConfirmDeleteProps) {
  const [asking, setAsking] = useState(false);

  if (!asking) {
    return (
      <Button
        writes={!offline}
        variant={triggerVariant}
        size="sm"
        aria-label={label}
        disabled={disabled}
        onClick={() => setAsking(true)}
      >
        {triggerText}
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
        <Button variant="danger" size="sm" writes={!offline} onClick={onConfirm} disabled={pending}>
          {pending ? 'Подождите…' : confirmText}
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
