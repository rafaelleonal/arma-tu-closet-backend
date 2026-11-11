import {
  BadRequestException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  type ArgumentsHost,
} from '@nestjs/common';
import { mock } from 'jest-mock-extended';
import { SafeLogger } from '../logging/safe-logger';
import { AllExceptionsFilter } from './all-exceptions.filter';
import { AppException, ERROR_MESSAGES } from './app.exception';

function respondTo(exception: unknown) {
  const logger = mock<SafeLogger>();
  const response = {
    locals: {} as Record<string, unknown>,
    status: jest.fn().mockReturnThis(),
    json: jest.fn(),
  };
  const host = {
    switchToHttp: () => ({ getResponse: () => response }),
  } as unknown as ArgumentsHost;

  new AllExceptionsFilter(logger).catch(exception, host);

  return { logger, response };
}

describe('AllExceptionsFilter', () => {
  it('answers an application error with its code and fixed message', () => {
    const { response } = respondTo(
      new AppException(HttpStatus.UNAUTHORIZED, 'ACCOUNT_DELETED'),
    );

    expect(response.status).toHaveBeenCalledWith(401);
    expect(response.json).toHaveBeenCalledWith({
      code: 'ACCOUNT_DELETED',
      message: ERROR_MESSAGES.ACCOUNT_DELETED,
    });
    expect(response.locals.errorCode).toBe('ACCOUNT_DELETED');
  });

  it('hides the content of an unexpected error', () => {
    const { response, logger } = respondTo(new Error('row canary-4f1d'));

    expect(response.status).toHaveBeenCalledWith(500);
    expect(response.json).toHaveBeenCalledWith({
      code: 'INTERNAL_ERROR',
      message: ERROR_MESSAGES.INTERNAL_ERROR,
    });
    expect(logger.error).toHaveBeenCalledWith(
      'INTERNAL_ERROR',
      expect.any(Error),
    );
  });

  it('does not echo validation details that quote the request', () => {
    const { response } = respondTo(
      new BadRequestException(['property canary-4f1d should not exist']),
    );

    expect(response.json).toHaveBeenCalledWith({
      code: 'VALIDATION_FAILED',
      message: ERROR_MESSAGES.VALIDATION_FAILED,
    });
  });

  it('denies without naming the permission that was required', () => {
    const { response, logger } = respondTo(
      new ForbiddenException('requires role: seller_admin'),
    );

    expect(response.json).toHaveBeenCalledWith({
      code: 'PERMISSION_DENIED',
      message: ERROR_MESSAGES.PERMISSION_DENIED,
    });
    expect(logger.error).not.toHaveBeenCalled();
  });

  it('answers a body parser rejection with its own client status', () => {
    const tooLarge = Object.assign(new Error('request entity too large'), {
      status: 413,
    });

    const { response, logger } = respondTo(tooLarge);

    expect(response.status).toHaveBeenCalledWith(413);
    expect(response.json).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'PAYLOAD_TOO_LARGE' }),
    );
    expect(logger.error).not.toHaveBeenCalled();
  });

  it('does not trust a server status carried by an unexpected error', () => {
    const { response } = respondTo(
      Object.assign(new Error('upstream'), { status: 502 }),
    );

    expect(response.status).toHaveBeenCalledWith(500);
  });

  it.each([
    [HttpStatus.METHOD_NOT_ALLOWED, 'REQUEST_REJECTED'],
    [HttpStatus.BAD_GATEWAY, 'INTERNAL_ERROR'],
  ])('maps an unlisted status %i to %s', (status, code) => {
    const { response } = respondTo(new HttpException('detail', status));

    expect(response.status).toHaveBeenCalledWith(status);
    expect(response.json).toHaveBeenCalledWith(
      expect.objectContaining({ code }),
    );
  });
});
