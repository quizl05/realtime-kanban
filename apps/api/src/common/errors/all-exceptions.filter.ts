import {
  type ArgumentsHost,
  Catch,
  type ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { STATUS_CODES } from 'node:http';
import { ValidationException, type ValidationIssue } from '../validation/zod-validation.pipe.js';

/** Единый формат ошибки API. */
export interface ErrorResponse {
  statusCode: number;
  error: string;
  message: string;
  details?: ValidationIssue[];
  path: string;
  timestamp: string;
}

function messageFrom(exception: HttpException): string {
  const response = exception.getResponse();
  if (typeof response === 'string') return response;
  if (typeof response === 'object' && 'message' in response) {
    const { message } = response;
    if (Array.isArray(message)) return message.map(String).join('; ');
    if (typeof message === 'string') return message;
  }
  return exception.message;
}

/** Ошибки express-middleware (например, битый JSON) приходят не как HttpException. */
function clientErrorStatus(exception: unknown): number | undefined {
  if (typeof exception !== 'object' || exception === null || !('status' in exception)) {
    return undefined;
  }
  const { status } = exception;
  return typeof status === 'number' && status >= 400 && status < 500 ? status : undefined;
}

@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger(AllExceptionsFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const req = http.getRequest<Request>();
    const res = http.getResponse<Response>();

    let statusCode: number;
    let message: string;
    let details: ValidationIssue[] | undefined;

    if (exception instanceof HttpException) {
      statusCode = exception.getStatus();
      message = messageFrom(exception);
      if (exception instanceof ValidationException) details = exception.issues;
    } else if (clientErrorStatus(exception) !== undefined) {
      statusCode = clientErrorStatus(exception) ?? HttpStatus.BAD_REQUEST;
      message = exception instanceof Error ? exception.message : 'Bad request';
    } else {
      statusCode = HttpStatus.INTERNAL_SERVER_ERROR;
      message = 'Internal server error';
      this.logger.error(
        exception instanceof Error ? (exception.stack ?? exception.message) : exception,
      );
    }

    const body: ErrorResponse = {
      statusCode,
      error: STATUS_CODES[statusCode] ?? 'Error',
      message,
      ...(details ? { details } : {}),
      path: req.url,
      timestamp: new Date().toISOString(),
    };
    res.status(statusCode).json(body);
  }
}
