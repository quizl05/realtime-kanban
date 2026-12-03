import { type FormEvent, type KeyboardEvent, useState } from 'react';
import { Button } from './Button';
import { FormError } from './FormError';
import { useWriteAccess } from '../offline/connectivity';

/** Ограничение длины названия совпадает с Zod-схемой titleBody в apps/api */
export const TITLE_MAX_LENGTH = 200;

interface TitleFormProps {
  /** Доступное имя поля, например «Название карточки» */
  label: string;
  submitLabel: string;
  pending: boolean;
  onSubmit: (title: string) => void;
  onCancel?: () => void;
  defaultValue?: string;
  placeholder?: string;
  error?: string | null;
  /**
   * Запись идёт через офлайн-очередь (колонки и карточки): форма работает и без соединения.
   * Без него форма пишет через REST напрямую и офлайн недоступна (флаг canWrite).
   */
  offline?: boolean;
}

/**
 * Маленькая форма с одним полем «название»: создание и переименование колонок и карточек.
 * Escape отменяет ввод. Чтобы очистить поле после успеха, родитель меняет key.
 */
export function TitleForm({
  label,
  submitLabel,
  pending,
  onSubmit,
  onCancel,
  defaultValue = '',
  placeholder,
  error,
  offline = false,
}: TitleFormProps) {
  const [value, setValue] = useState(defaultValue);
  const title = value.trim();
  const { canWrite } = useWriteAccess();

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    // Enter в поле отправляет форму и без кнопки: прямую запись офлайн тоже не пускаем
    if (title && !pending && (offline || canWrite)) onSubmit(title);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Escape' && onCancel) {
      event.preventDefault();
      // Escape отменяет только ввод, а не закрывает окно, в котором стоит форма
      event.stopPropagation();
      onCancel();
    }
  };

  return (
    <form onSubmit={submit} className="flex flex-col gap-2">
      {error && <FormError message={error} />}
      <input
        aria-label={label}
        value={value}
        onChange={(event) => setValue(event.target.value)}
        onKeyDown={onKeyDown}
        maxLength={TITLE_MAX_LENGTH}
        placeholder={placeholder ?? label}
        autoFocus
        className="rounded-control border border-divider bg-surface px-3 py-2 text-[15px] text-ink caret-accent transition-colors placeholder:text-neutral-500 hover:border-neutral-400 focus-visible:border-accent focus-visible:outline-none"
      />
      <div className="flex gap-2">
        <Button type="submit" writes={!offline} disabled={pending || !title}>
          {pending ? 'Сохраняем…' : submitLabel}
        </Button>
        {onCancel && (
          <Button variant="ghost" onClick={onCancel} disabled={pending}>
            Отмена
          </Button>
        )}
      </div>
    </form>
  );
}
