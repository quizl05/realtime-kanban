import type { FastifyError, FastifyInstance } from 'fastify';
import fp from 'fastify-plugin';
import { hasZodFastifySchemaValidationErrors } from 'fastify-type-provider-zod';
import { STATUS_CODES } from 'node:http';
import { defaultErrorCode, type ErrorCode, HttpError } from '../lib/http-error.js';

export interface ValidationIssue {
  path: string;
  message: string;
}

/** Единый формат ошибки API. */
export interface ErrorResponse {
  statusCode: number;
  error: string;
  /** Машинный код причины (см. ErrorCode): по нему клиент различает отказы, не читая текст */
  code: ErrorCode;
  message: string;
  details?: ValidationIssue[];
  path: string;
  timestamp: string;
}

function errorBody(
  statusCode: number,
  message: string,
  path: string,
  details?: ValidationIssue[],
  code: ErrorCode = defaultErrorCode(statusCode),
): ErrorResponse {
  return {
    statusCode,
    error: STATUS_CODES[statusCode] ?? 'Error',
    code,
    message,
    ...(details ? { details } : {}),
    path,
    timestamp: new Date().toISOString(),
  };
}

/** "/title" или "/items/0/name" → "title", "items.0.name" */
function toDotPath(instancePath: string): string {
  return instancePath.split('/').filter(Boolean).join('.');
}

function isClientError(error: FastifyError): boolean {
  return typeof error.statusCode === 'number' && error.statusCode >= 400 && error.statusCode < 500;
}

async function errorsPlugin(app: FastifyInstance): Promise<void> {
  app.setErrorHandler((error: FastifyError, request, reply) => {
    if (hasZodFastifySchemaValidationErrors(error)) {
      const details = error.validation.map((issue) => ({
        path: toDotPath(issue.instancePath),
        message: issue.message ?? 'Invalid value',
      }));
      return reply
        .status(400)
        .send(errorBody(400, 'Validation failed', request.url, details, 'VALIDATION_FAILED'));
    }

    // Ошибки Fastify с 4xx (битый JSON, слишком большое тело и т. п.) отдаём как есть
    if (isClientError(error)) {
      const statusCode = error.statusCode ?? 400;
      const code = error instanceof HttpError ? error.errorCode : defaultErrorCode(statusCode);
      return reply
        .status(statusCode)
        .send(errorBody(statusCode, error.message, request.url, undefined, code));
    }

    // Всё остальное — 500 без деталей наружу, стек только в лог
    request.log.error({ err: error }, 'Unhandled error');
    return reply.status(500).send(errorBody(500, 'Internal server error', request.url));
  });

  app.setNotFoundHandler((request, reply) => {
    return reply
      .status(404)
      .send(errorBody(404, `Cannot ${request.method} ${request.url}`, request.url));
  });
}

export default fp(errorsPlugin, { name: 'errors' });
