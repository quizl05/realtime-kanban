import { generateKeyBetween } from 'fractional-indexing';

/**
 * Ключи fractional indexing: строки, сравниваемые побайтово
 * (в Postgres колонка position с COLLATE "C", в JS обычное сравнение строк).
 */

/** Ключ после последнего элемента (или первый ключ в пустом списке) */
export function positionAfter(last: string | null): string {
  return generateKeyBetween(last, null);
}

/** Ключ строго между двумя соседями; null означает край списка */
export function positionBetween(before: string | null, after: string | null): string {
  return generateKeyBetween(before, after);
}
