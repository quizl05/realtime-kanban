import { Button } from './Button';

interface ToastProps {
  message: string;
  onClose: () => void;
  /** Внутри общей стопки уведомлений: без собственного позиционирования */
  inline?: boolean;
}

/** Сообщение внизу экрана: ошибки переноса, закрытая из-за удаления карточка и т. п. */
const floating = 'fixed bottom-6 left-1/2 z-40 w-[min(520px,calc(100%-32px))] -translate-x-1/2';

export function Toast({ message, onClose, inline = false }: ToastProps) {
  return (
    <div
      role="alert"
      className={`${inline ? '' : floating} flex items-start gap-3 rounded-group border border-danger/45 bg-surface px-4 py-3 text-sm text-danger-soft shadow-lg`}
    >
      <p className="flex-1">{message}</p>
      <Button variant="ghost" size="sm" onClick={onClose}>
        Закрыть
      </Button>
    </div>
  );
}
