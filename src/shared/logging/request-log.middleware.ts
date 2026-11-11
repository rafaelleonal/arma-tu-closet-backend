import type { NextFunction, Request, Response } from 'express';
import type { SafeLogger } from './safe-logger';

const APP_VERSION_HEADER = 'x-app-version';
const APP_VERSION_FORMAT = /^\d{1,4}\.\d{1,4}\.\d{1,4}(\+\d{1,9})?$/;

/** A header is client-controlled text: anything but a plain version is dropped. */
export function readAppVersion(header: unknown): string {
  return typeof header === 'string' && APP_VERSION_FORMAT.test(header)
    ? header
    : 'unknown';
}

/** Logs the matched route pattern, never the raw URL, which can carry values. */
export function requestLogMiddleware(logger: SafeLogger) {
  return (request: Request, response: Response, next: NextFunction): void => {
    const startedAt = process.hrtime.bigint();
    response.on('finish', () => {
      const routePath = (request.route as { path?: string } | undefined)?.path;
      logger.request({
        route: `${request.method} ${routePath ?? 'unmatched'}`,
        status: response.statusCode,
        durationMs: Number((process.hrtime.bigint() - startedAt) / 1_000_000n),
        appVersion: readAppVersion(request.headers[APP_VERSION_HEADER]),
        errorCode: response.locals.errorCode as string | undefined,
      });
    });
    next();
  };
}
