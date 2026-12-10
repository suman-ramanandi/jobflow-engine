import {
  type ArgumentsHost,
  Catch,
  type ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { ThrottlerException } from '@nestjs/throttler';
import { Prisma } from '@jobflow/db';
import { IdempotencyConflictError, PayloadTooLargeError } from '@jobflow/shared';
import type { Request, Response } from 'express';

interface ErrorBody {
  code: string;
  message: string;
  details?: unknown;
}

const statusCodes: Record<number, string> = {
  400: 'bad_request',
  401: 'unauthorized',
  403: 'forbidden',
  404: 'not_found',
  409: 'conflict',
  413: 'payload_too_large',
  422: 'unprocessable_entity',
  429: 'rate_limited',
};

@Catch()
export class HttpExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger('HttpExceptionFilter');

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const res = ctx.getResponse<Response>();
    const req = ctx.getRequest<Request>();

    const [status, body] = this.translate(exception);
    if (status >= 500) {
      this.logger.error({ err: exception, path: req.url }, 'Unhandled error');
    }

    res.status(status).json({ error: { ...body, requestId: req.id } });
  }

  private translate(exception: unknown): [number, ErrorBody] {
    if (exception instanceof ThrottlerException) {
      return [429, { code: 'rate_limited', message: 'Too many requests' }];
    }

    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      const response = exception.getResponse();
      const code = statusCodes[status] ?? 'error';
      if (typeof response === 'string') return [status, { code, message: response }];

      const { message, code: customCode } = response as {
        message?: string | string[];
        code?: string;
      };
      // class-validator reports one message per failed constraint.
      if (Array.isArray(message)) {
        return [
          status,
          { code: 'validation_failed', message: 'Request validation failed', details: message },
        ];
      }
      return [status, { code: customCode ?? code, message: message ?? exception.message }];
    }

    if (exception instanceof IdempotencyConflictError) {
      return [409, { code: 'idempotency_conflict', message: exception.message }];
    }
    if (exception instanceof PayloadTooLargeError) {
      return [413, { code: 'payload_too_large', message: exception.message }];
    }

    if (isDatabaseUnavailable(exception)) {
      return [
        503,
        {
          code: 'database_unavailable',
          message: 'Database temporarily unavailable; retry shortly',
        },
      ];
    }

    if (exception instanceof Prisma.PrismaClientKnownRequestError) {
      if (exception.code === 'P2025')
        return [404, { code: 'not_found', message: 'Resource not found' }];
      if (exception.code === 'P2002') {
        return [409, { code: 'conflict', message: 'A resource with these values already exists' }];
      }
    }

    return [
      HttpStatus.INTERNAL_SERVER_ERROR,
      { code: 'internal_error', message: 'Internal server error' },
    ];
  }
}

const CONNECTION_ERRORS = new Set(['P1001', 'P1002', 'P1008', 'P1017', 'P2024']);

function isDatabaseUnavailable(err: unknown): boolean {
  return (
    err instanceof Prisma.PrismaClientInitializationError ||
    (err instanceof Prisma.PrismaClientKnownRequestError && CONNECTION_ERRORS.has(err.code))
  );
}
