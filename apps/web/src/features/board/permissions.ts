import type { BoardRole } from '../../api/types';

/** Менять доску, колонки и карточки могут owner и editor; viewer только читает */
export function canEditBoard(role: BoardRole): boolean {
  return role === 'owner' || role === 'editor';
}

export const roleLabels: Record<BoardRole, string> = {
  owner: 'Владелец',
  editor: 'Редактор',
  viewer: 'Только просмотр',
};
