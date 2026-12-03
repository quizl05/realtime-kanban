import type { ButtonHTMLAttributes, MouseEvent, Ref } from 'react';
import { useWriteAccess } from '../offline/connectivity';

const variants = {
  // Градиент мятный → голубой, как активные переключатели в дизайне
  primary:
    'bg-linear-110 from-accent to-sky text-bg hover:shadow-[0_0_30px_-2px_var(--color-accent-300)]',
  secondary:
    'border border-divider text-ink hover:border-accent/60 hover:bg-linear-135 hover:from-accent-200 hover:to-sky/15',
  // Второстепенные действия на карточках и колонках
  ghost: 'text-neutral-700 hover:bg-neutral-200 hover:text-ink',
  danger: 'border border-danger/50 bg-danger/12 text-danger-soft hover:bg-danger/20',
} as const;

const sizes = {
  md: 'px-3 py-[7px] text-[13px]',
  sm: 'px-2 py-1 text-xs',
} as const;

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: keyof typeof variants;
  size?: keyof typeof sizes;
  // В React 19 ref — обычный проп, он уходит в <button> вместе с остальными
  ref?: Ref<HTMLButtonElement>;
  /**
   * Кнопка пишет через REST напрямую (доски, участники): без соединения она недоступна
   * (aria-disabled) и объясняет почему. Колонки и карточки идут через офлайн-очередь
   * и этот флаг не ставят.
   */
  writes?: boolean;
}

export function Button({
  variant = 'primary',
  size = 'md',
  type = 'button',
  className = '',
  writes = false,
  onClick,
  title,
  ...rest
}: ButtonProps) {
  const { canWrite, hint } = useWriteAccess();
  const blocked = writes && !canWrite;

  return (
    <button
      // Заблокированная кнопка не отправляет форму и не реагирует на нажатие,
      // но остаётся в фокусе и показывает подсказку (у disabled подсказки не видно)
      type={blocked ? 'button' : type}
      {...rest}
      {...(blocked ? { 'aria-disabled': true } : {})}
      title={blocked ? (hint ?? undefined) : title}
      onClick={(event: MouseEvent<HTMLButtonElement>) => {
        if (blocked) return event.preventDefault();
        onClick?.(event);
      }}
      className={`cursor-pointer aria-disabled:cursor-not-allowed aria-disabled:opacity-45 aria-disabled:hover:translate-y-0 rounded-control font-extrabold transition duration-200 hover:-translate-y-px active:scale-[.97] disabled:cursor-not-allowed disabled:opacity-45 disabled:hover:translate-y-0 ${sizes[size]} ${variants[variant]} ${className}`}
    />
  );
}
