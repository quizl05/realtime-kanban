import { type InputHTMLAttributes, useId } from 'react';

interface TextFieldProps extends InputHTMLAttributes<HTMLInputElement> {
  label: string;
  hint?: string;
}

export function TextField({ label, hint, className = '', ...input }: TextFieldProps) {
  const id = useId();
  const hintId = `${id}-hint`;

  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-[13px] text-neutral-700">
        {label}
      </label>
      <input
        id={id}
        {...(hint ? { 'aria-describedby': hintId } : {})}
        {...input}
        className={`rounded-control border border-divider bg-surface px-3 py-2 text-[15px] text-ink caret-accent transition-colors placeholder:text-neutral-500 hover:border-neutral-400 focus-visible:border-accent focus-visible:outline-none ${className}`}
      />
      {hint && (
        <p id={hintId} className="text-xs text-neutral-600">
          {hint}
        </p>
      )}
    </div>
  );
}
