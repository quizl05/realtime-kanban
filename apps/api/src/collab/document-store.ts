import type { PrismaClient } from '../generated/prisma/client.js';

/**
 * Где лежат состояния Yjs-документов описаний карточек.
 * Интерфейс позволяет подменить хранилище в тестах.
 */
export interface DocumentStore {
  /** Состояние документа (Y.encodeStateAsUpdate) или null, если документа ещё нет */
  load(cardId: string): Promise<Uint8Array | null>;
  /** Сохраняет состояние целиком (upsert) */
  save(cardId: string, state: Uint8Array): Promise<void>;
  delete(cardId: string): Promise<void>;
}

/** Хранилище в Postgres: таблица CardDocument, строка удаляется каскадом вместе с карточкой */
export class PrismaDocumentStore implements DocumentStore {
  constructor(private readonly prisma: PrismaClient) {}

  async load(cardId: string): Promise<Uint8Array | null> {
    const row = await this.prisma.cardDocument.findUnique({
      where: { cardId },
      select: { state: true },
    });
    return row ? new Uint8Array(row.state) : null;
  }

  async save(cardId: string, state: Uint8Array): Promise<void> {
    // Prisma ждёт Uint8Array<ArrayBuffer>: копия отвязывает данные от общего буфера Yjs
    const bytes = new Uint8Array(state);
    await this.prisma.cardDocument.upsert({
      where: { cardId },
      create: { cardId, state: bytes },
      update: { state: bytes },
    });
  }

  async delete(cardId: string): Promise<void> {
    await this.prisma.cardDocument.deleteMany({ where: { cardId } });
  }
}
