import {
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  useEffect,
  useId,
  useRef,
} from 'react';
import { createPortal } from 'react-dom';
import { Button } from './Button';

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

interface DialogProps {
  title: string;
  onClose: () => void;
  children: ReactNode;
  /**
   * Куда вернуть фокус после закрытия. Без него фокус вернётся на элемент, где был при открытии,
   * но Safari не переводит фокус на кнопку по клику, и это может оказаться не та кнопка.
   */
  returnFocusRef?: RefObject<HTMLElement | null>;
  /** Широкое окно: для панели карточки с редактором */
  wide?: boolean;
}

/**
 * Модальное окно: фокус переходит внутрь и не уходит наружу по Tab,
 * Escape и клик по фону закрывают, после закрытия фокус возвращается туда, где был.
 * Показывается, пока смонтировано: родитель решает, рендерить ли его.
 */
export function Dialog({ title, onClose, children, returnFocusRef, wide = false }: DialogProps) {
  const titleId = useId();
  const panelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const panel = panelRef.current;
    const first = panel?.querySelector<HTMLElement>(FOCUSABLE);
    (first ?? panel)?.focus();
    return () => (returnFocusRef?.current ?? previous)?.focus();
  }, [returnFocusRef]);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') {
      event.stopPropagation();
      onClose();
      return;
    }
    if (event.key !== 'Tab' || !panelRef.current) return;
    const focusable = [...panelRef.current.querySelectorAll<HTMLElement>(FOCUSABLE)];
    const first = focusable[0];
    const last = focusable.at(-1);
    if (!first || !last) return event.preventDefault();
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  };

  return createPortal(
    <div
      className="fixed inset-0 z-30 flex items-start justify-center overflow-y-auto bg-bg/70 px-4 py-12 backdrop-blur-[6px]"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        onKeyDown={onKeyDown}
        className={`flex w-full ${wide ? 'max-w-[760px]' : 'max-w-[520px]'} animate-rise flex-col gap-5 rounded-card border border-divider bg-surface bg-linear-to-b from-accent-100 to-transparent p-6 text-ink shadow-lg focus:outline-none`}
      >
        <div className="flex items-start justify-between gap-4">
          <h2 id={titleId} className="font-heading text-xl font-extrabold">
            {title}
          </h2>
          <Button variant="ghost" size="sm" onClick={onClose} aria-label="Закрыть окно">
            Закрыть
          </Button>
        </div>
        {children}
      </div>
    </div>,
    document.body,
  );
}
