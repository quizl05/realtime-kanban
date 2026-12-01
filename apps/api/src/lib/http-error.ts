/**
 * Машинные коды ошибок в теле ответа (`code`). Клиент различает по ним причины отказа,
 * не разбирая текст сообщения: например, при воспроизведении офлайн-очереди
 * 404 `CARD_NOT_FOUND` значит «карточку удалили», 403 `INSUFFICIENT_ROLE` — «прав больше нет»,
 * 409 `POSITION_CONFLICT` — «порядок изменился, перечитай доску».
 */
export type ErrorCode =
  // общие, по статусу
  | 'BAD_REQUEST'
  | 'VALIDATION_FAILED'
  | 'UNAUTHORIZED'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'GONE'
  | 'PAYLOAD_TOO_LARGE'
  | 'RATE_LIMITED'
  | 'INTERNAL'
  // доски
  | 'BOARD_NOT_FOUND'
  | 'COLUMN_NOT_FOUND'
  | 'CARD_NOT_FOUND'
  | 'MEMBER_NOT_FOUND'
  | 'USER_NOT_FOUND'
  | 'INSUFFICIENT_ROLE'
  | 'POSITION_CONFLICT'
  | 'INVALID_NEIGHBOUR'
  | 'ALREADY_MEMBER'
  | 'LAST_OWNER'
  // офлайн-очередь и синхронизация
  | 'ID_CONFLICT'
  | 'INVALID_OP_ID'
  | 'OP_ID_CONFLICT'
  | 'RESYNC_REQUIRED';

const DEFAULT_CODES: Record<number, ErrorCode> = {
  400: 'BAD_REQUEST',
  401: 'UNAUTHORIZED',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
  409: 'CONFLICT',
  410: 'GONE',
  413: 'PAYLOAD_TOO_LARGE',
  429: 'RATE_LIMITED',
};

/** Код по статусу, если конкретного нет */
export function defaultErrorCode(statusCode: number): ErrorCode {
  return DEFAULT_CODES[statusCode] ?? (statusCode >= 500 ? 'INTERNAL' : 'BAD_REQUEST');
}

/**
 * Ошибка с HTTP-статусом и машинным кодом. Глобальный error handler отдаёт 4xx с её
 * сообщением и кодом в едином формате, а 5xx прячет за «Internal server error».
 */
export class HttpError extends Error {
  readonly statusCode: number;
  readonly errorCode: ErrorCode;

  constructor(statusCode: number, message: string, code: ErrorCode = defaultErrorCode(statusCode)) {
    super(message);
    this.name = 'HttpError';
    this.statusCode = statusCode;
    this.errorCode = code;
  }
}

export const unauthorized = (message = 'Unauthorized') => new HttpError(401, message);
