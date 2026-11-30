import type { z } from 'zod';

export interface ZodDto<TSchema extends z.ZodType> {
  new (): z.output<TSchema>;
  readonly schema: TSchema;
}

/**
 * Класс-DTO из Zod-схемы: тип берётся из схемы, а глобальный ZodValidationPipe
 * находит схему по статическому полю `schema`.
 *
 * @example
 * class CreateBoardDto extends createZodDto(createBoardSchema) {}
 */
export function createZodDto<TSchema extends z.ZodType>(schema: TSchema): ZodDto<TSchema> {
  // Класс нужен как носитель схемы: Nest передаёт его в пайп как metatype параметра
  // eslint-disable-next-line @typescript-eslint/no-extraneous-class
  class Dto {
    static readonly schema = schema;
  }
  return Dto as unknown as ZodDto<TSchema>;
}
