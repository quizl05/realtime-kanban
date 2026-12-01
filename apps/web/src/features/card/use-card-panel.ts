import { useCallback, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router';
import type { BoardDetail, Card } from '../../api/types';

const CARD_PARAM = 'card';

function findCard(board: BoardDetail, cardId: string): Card | null {
  for (const column of board.columns) {
    const card = column.cards.find((c) => c.id === cardId);
    if (card) return card;
  }
  return null;
}

/** Карточка на странице доски: ищем по data-card-id без построения селектора из адреса */
function cardElement(cardId: string): HTMLElement | null {
  for (const element of document.querySelectorAll<HTMLElement>('[data-card-id]')) {
    if (element.dataset.cardId === cardId) return element;
  }
  return null;
}

/**
 * Открытая карточка живёт в адресе: /boards/:boardId?card=<cardId>, такую ссылку можно отправить.
 * Если карточка исчезла с доски (card:deleted, удалили колонку), панель закрывается с сообщением.
 */
export function useCardPanel(board: BoardDetail | undefined) {
  const [params, setParams] = useSearchParams();
  const cardId = params.get(CARD_PARAM);
  const card = board && cardId ? findCard(board, cardId) : null;

  /** Куда вернуть фокус после закрытия: на карточку, с которой открыли */
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const lastSeen = useRef<{ id: string; title: string } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const open = useCallback(
    (id: string, element: HTMLElement) => {
      returnFocusRef.current = element;
      setNotice(null);
      setParams((current) => {
        const next = new URLSearchParams(current);
        next.set(CARD_PARAM, id);
        return next;
      });
    },
    [setParams],
  );

  const close = useCallback(() => {
    // Открыли по ссылке или карточку перерисовали: ищем её на странице заново
    if (cardId && !returnFocusRef.current?.isConnected)
      returnFocusRef.current = cardElement(cardId);
    setParams(
      (current) => {
        const next = new URLSearchParams(current);
        next.delete(CARD_PARAM);
        return next;
      },
      { replace: true },
    );
  }, [cardId, setParams]);

  const gone = useCallback(
    (message: string) => {
      setNotice(message);
      close();
    },
    [close],
  );

  useEffect(() => {
    if (!board || !cardId) return;
    if (card) {
      lastSeen.current = { id: card.id, title: card.title };
      return;
    }
    gone(
      lastSeen.current?.id === cardId
        ? `Карточку «${lastSeen.current.title}» удалили.`
        : 'Карточка не найдена: возможно, её удалили.',
    );
  }, [board, cardId, card, gone]);

  return {
    card,
    open,
    close,
    gone,
    notice,
    clearNotice: () => setNotice(null),
    returnFocusRef,
  };
}
