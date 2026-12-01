import type { ButtonHTMLAttributes, Ref } from 'react';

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
}

export function Button({
  variant = 'primary',
  size = 'md',
  type = 'button',
  className = '',
  ...rest
}: ButtonProps) {
  return (
    <button
      type={type}
      {...rest}
      className={`cursor-pointer rounded-control font-extrabold transition duration-200 hover:-translate-y-px active:scale-[.97] disabled:cursor-not-allowed disabled:opacity-45 disabled:hover:translate-y-0 ${sizes[size]} ${variants[variant]} ${className}`}
    />
  );
}
