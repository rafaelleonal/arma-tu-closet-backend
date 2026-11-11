import { EventEmitter } from 'node:events';
import type { Request, Response } from 'express';
import { readAppVersion, requestLogMiddleware } from './request-log.middleware';
import { describeError, SafeLogger } from './safe-logger';

describe('describeError', () => {
  it('keeps the class and code locations but never the message', () => {
    const error = new TypeError('photo bytes: canary-4f1d');

    const described = describeError(error);

    expect(described.errorName).toBe('TypeError');
    expect(described.frames.length).toBeGreaterThan(0);
    expect(JSON.stringify(described)).not.toContain('canary-4f1d');
  });

  it('describes a thrown value that is not an error by its type', () => {
    expect(describeError('canary-4f1d')).toEqual({
      errorName: 'string',
      frames: [],
    });
  });
});

describe('SafeLogger', () => {
  let lines: Record<string, unknown>[];

  beforeEach(() => {
    lines = [];
    jest.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      lines.push(JSON.parse(String(chunk)) as Record<string, unknown>);
      return true;
    });
  });
  afterEach(() => jest.restoreAllMocks());

  it('writes one JSON line per request with the closed field list', () => {
    new SafeLogger().request({
      route: 'GET /api/me',
      status: 200,
      durationMs: 12,
      appVersion: '1.0.0',
    });

    expect(lines).toEqual([
      {
        severity: 'INFO',
        type: 'request',
        route: 'GET /api/me',
        status: 200,
        durationMs: 12,
        appVersion: '1.0.0',
      },
    ]);
  });

  it('marks a server failure as an error', () => {
    new SafeLogger().request({
      route: 'GET /api/me',
      status: 503,
      durationMs: 1,
      appVersion: 'unknown',
    });

    expect(lines[0].severity).toBe('ERROR');
  });

  it('logs an error without its message', () => {
    new SafeLogger().error('INTERNAL_ERROR', new Error('canary-4f1d'));

    expect(lines[0]).toMatchObject({
      errorCode: 'INTERNAL_ERROR',
      errorName: 'Error',
    });
    expect(JSON.stringify(lines)).not.toContain('canary-4f1d');
  });

  it('logs the counts of a scheduled task', () => {
    new SafeLogger().task({ task: 'account-deletions', counts: { purged: 2 } });

    expect(lines[0]).toMatchObject({
      type: 'task',
      task: 'account-deletions',
      counts: { purged: 2 },
    });
  });
});

describe('readAppVersion', () => {
  it.each(['1.4.0', '1.4.0+52'])('keeps the version %s', (version) => {
    expect(readAppVersion(version)).toBe(version);
  });

  it.each([undefined, '', 'canary-4f1d', '1.4.0 <script>', ['1.0.0']])(
    'drops %p',
    (header) => {
      expect(readAppVersion(header)).toBe('unknown');
    },
  );
});

describe('requestLogMiddleware', () => {
  function finishRequest(request: Partial<Request>, errorCode?: string) {
    const logger = { request: jest.fn() } as unknown as SafeLogger;
    const response = Object.assign(new EventEmitter(), {
      statusCode: errorCode ? 401 : 200,
      locals: { errorCode },
    }) as unknown as Response;
    const next = jest.fn();

    requestLogMiddleware(logger)(request as Request, response, next);
    response.emit('finish');

    expect(next).toHaveBeenCalled();
    return (logger.request as jest.Mock).mock.calls[0][0] as Record<
      string,
      unknown
    >;
  }

  it('logs the route pattern instead of the requested URL', () => {
    const entry = finishRequest({
      method: 'GET',
      url: '/api/me?email=canary-4f1d',
      route: { path: '/api/me' },
      headers: { 'x-app-version': '1.4.0' },
    });

    expect(entry).toMatchObject({
      route: 'GET /api/me',
      status: 200,
      appVersion: '1.4.0',
    });
    expect(JSON.stringify(entry)).not.toContain('canary-4f1d');
  });

  it('logs an unknown path as unmatched, with its error code', () => {
    const entry = finishRequest(
      { method: 'GET', url: '/canary-4f1d', headers: {} },
      'AUTH_REQUIRED',
    );

    expect(entry).toMatchObject({
      route: 'GET unmatched',
      status: 401,
      errorCode: 'AUTH_REQUIRED',
    });
  });
});
