import {
  BadRequestException,
  Injectable,
  type PipeTransform,
  type ArgumentMetadata,
} from '@nestjs/common';
import { z } from 'zod';

export interface ValidationIssue {
  path: string;
  message: string;
}

export class ValidationException extends BadRequestException {
  constructor(readonly issues: ValidationIssue[]) {
    super('Validation failed');
  }
}

function getSchema(metatype: ArgumentMetadata['metatype']): z.ZodType | undefined {
  if (!metatype || !('schema' in metatype)) return undefined;
  const schema: unknown = metatype.schema;
  return schema instanceof z.ZodType ? schema : undefined;
}

/** Глобальный пайп: валидирует body / query / params, если их тип создан через createZodDto. */
@Injectable()
export class ZodValidationPipe implements PipeTransform {
  transform(value: unknown, metadata: ArgumentMetadata): unknown {
    const schema = getSchema(metadata.metatype);
    if (!schema) return value;

    const result = schema.safeParse(value);
    if (!result.success) {
      throw new ValidationException(
        result.error.issues.map((issue) => ({
          path: issue.path.map(String).join('.'),
          message: issue.message,
        })),
      );
    }
    return result.data;
  }
}
