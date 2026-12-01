import type { Prisma } from '../../generated/prisma/client.js';
import { isRecordNotFound } from '../../lib/prisma-errors.js';
import { boardNotFound } from './board-access.js';

/**
 * Увеличивает версию доски на 1 и возвращает новую. Вызывается первой командой в транзакции
 * каждой записи: UPDATE блокирует строку доски до коммита, поэтому записи одной доски
 * идут по очереди, проверки внутри транзакции видят актуальное состояние,
 * а версии событий идут подряд без пропусков и повторов.
 */
export async function bumpVersion(tx: Prisma.TransactionClient, boardId: string): Promise<number> {
  try {
    const { version } = await tx.board.update({
      where: { id: boardId },
      data: { version: { increment: 1 } },
      select: { version: true },
    });
    return version;
  } catch (error) {
    // Доску удалили между проверкой прав и записью
    throw isRecordNotFound(error) ? boardNotFound() : error;
  }
}
