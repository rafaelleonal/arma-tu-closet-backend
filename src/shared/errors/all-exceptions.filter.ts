import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
} from '@nestjs/common';
import type { Response } from 'express';
import { SafeLogger } from '../logging/safe-logger';
import { AppException, errorBody, type ErrorCode } from './app.exception';

const CODE_BY_STATUS: Partial<Record<number, ErrorCode>> = {
  [HttpStatus.BAD_REQUEST]: 'VALIDATION_FAILED',
  [HttpStatus.UNAUTHORIZED]: 'AUTH_REQUIRED',
  [HttpStatus.FORBIDDEN]: 'PERMISSION_DENIED',
  [HttpStatus.NOT_FOUND]: 'NOT_FOUND',
  [HttpStatus.PAYLOAD_TOO_LARGE]: 'PAYLOAD_TOO_LARGE',
  [HttpStatus.TOO_MANY_REQUESTS]: 'TOO_MANY_REQUESTS',
  [HttpStatus.SERVICE_UNAVAILABLE]: 'SERVICE_UNAVAILABLE',
};

export function resolveError(exception: unknown): {
  status: number;
  code: ErrorCode;
} {
  if (exception instanceof AppException)
    return { status: exception.getStatus(), code: exception.code };
  if (exception instanceof HttpException) {
    const status = exception.getStatus();
    const fallback = status >= 500 ? 'INTERNAL_ERROR' : 'REQUEST_REJECTED';
    return { status, code: CODE_BY_STATUS[status] ?? fallback };
  }
  const status = clientErrorStatus(exception);
  if (status)
    return { status, code: CODE_BY_STATUS[status] ?? 'REQUEST_REJECTED' };
  return { status: HttpStatus.INTERNAL_SERVER_ERROR, code: 'INTERNAL_ERROR' };
}

/** The body parser rejects with `http-errors` objects, not Nest exceptions. */
function clientErrorStatus(exception: unknown): number | null {
  const status = (exception as { status?: unknown } | null)?.status;
  return typeof status === 'number' && status >= 400 && status < 500
    ? status
    : null;
}

@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  constructor(private readonly logger: SafeLogger) {}

  catch(exception: unknown, host: ArgumentsHost): void {
    const response = host.switchToHttp().getResponse<Response>();
    const { status, code } = resolveError(exception);
    // A deliberate refusal is logged where it is decided, with its context.
    if (status >= 500 && !(exception instanceof AppException))
      this.logger.error(code, exception);
    if (exception instanceof AppException && exception.retryAfterSeconds)
      response.setHeader('Retry-After', String(exception.retryAfterSeconds));
    response.locals.errorCode = code;
    response.status(status).json(errorBody(code));
  }
}
