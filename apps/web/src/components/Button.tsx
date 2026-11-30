import type { ButtonHTMLAttributes } from 'react';

const variants = {
  // Градиент мятный → голубой, как активные переключатели в дизайне
  primary:
    'bg-linear-110 from-accent to-sky text-bg hover:shadow-[0_0_30px_-2px_var(--color-accent-300)]',
  secondary:
    'border border-divider text-ink hover:border-accent/60 hover:bg-linear-135 hover:from-accent-200 hover:to-sky/15',
} as const;

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: keyof typeof variants;
}

export function Button({
  variant = 'primary',
  type = 'button',
  className = '',
  ...rest
}: ButtonProps) {
  return (
    <button
      type={type}
      {...rest}
      className={`cursor-pointer rounded-control px-3 py-[7px] text-[13px] font-extrabold transition duration-200 hover:-translate-y-px active:scale-[.97] disabled:cursor-not-allowed disabled:opacity-45 disabled:hover:translate-y-0 ${variants[variant]} ${className}`}
    />
  );
}
