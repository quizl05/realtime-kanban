/**
 * Ошибка с HTTP-статусом. Глобальный error handler отдаёт 4xx с её сообщением
 * в едином формате, а 5xx прячет за «Internal server error».
 */
export class HttpError extends Error {
  readonly statusCode: number;

  constructor(statusCode: number, message: string) {
    super(message);
    this.name = 'HttpError';
    this.statusCode = statusCode;
  }
}

export const unauthorized = (message = 'Unauthorized') => new HttpError(401, message);
