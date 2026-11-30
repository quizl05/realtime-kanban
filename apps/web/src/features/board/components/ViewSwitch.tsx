export type BoardViewMode = 'board' | 'list';

const options: { value: BoardViewMode; label: string }[] = [
  { value: 'board', label: 'Доска' },
  { value: 'list', label: 'Список' },
];

interface ViewSwitchProps {
  value: BoardViewMode;
  onChange?: (value: BoardViewMode) => void;
}

/** Переключатель «Доска / Список». Вид «Список» появится позже, пока только вёрстка. */
export function ViewSwitch({ value, onChange }: ViewSwitchProps) {
  return (
    <div
      role="group"
      aria-label="Вид доски"
      className="flex gap-[3px] rounded-group border border-divider bg-white/3 p-[3px]"
    >
      {options.map((option) => {
        const active = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            aria-pressed={active}
            onClick={() => onChange?.(option.value)}
            className={`cursor-pointer rounded-segment px-3.5 py-[7px] text-[13px] font-semibold transition-colors duration-300 ${
              active ? 'bg-linear-135 from-accent to-sky text-bg' : 'text-ink'
            }`}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}
