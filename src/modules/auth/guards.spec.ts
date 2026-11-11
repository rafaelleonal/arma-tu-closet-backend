import type { ExecutionContext } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import { mock } from 'jest-mock-extended';
import type { AppConfig } from '../../config/configuration';
import type { TokenVerifier } from '../../shared/auth/token-verifier';
import { AuthGuard } from './auth.guard';
import { AuthService } from './auth.service';
import { TaskGuard } from './task.guard';

function contextFor(request: object): ExecutionContext {
  return {
    getHandler: () => contextFor,
    getClass: () => Object,
    switchToHttp: () => ({ getRequest: () => request }),
  } as unknown as ExecutionContext;
}

describe('AuthGuard', () => {
  const reflector = mock<Reflector>();
  const auth = mock<AuthService>();
  const guard = new AuthGuard(reflector, auth);

  beforeEach(() => jest.resetAllMocks());

  it('attaches the authenticated person to the request', async () => {
    const user = { id: 'user-id', authenticatedAt: null };
    auth.authenticate.mockResolvedValue(user);
    const request = { headers: { authorization: 'Bearer token' }, user: null };

    await guard.canActivate(contextFor(request));

    expect(auth.authenticate).toHaveBeenCalledWith('token');
    expect(request.user).toBe(user);
  });

  it('lets a public route through without reading the session', async () => {
    reflector.getAllAndOverride.mockReturnValue(true);

    await expect(guard.canActivate(contextFor({ headers: {} }))).resolves.toBe(
      true,
    );
    expect(auth.authenticate).not.toHaveBeenCalled();
  });
});

describe('TaskGuard', () => {
  const tasks = {
    audience: 'https://api.test',
    serviceAccountEmail: 'scheduler@project.iam.gserviceaccount.com',
  };
  const verifier = mock<TokenVerifier>();
  const config = mock<ConfigService<AppConfig, true>>();
  const guard = new TaskGuard(verifier, config);
  const request = { headers: { authorization: 'Bearer token' } };

  beforeEach(() => {
    jest.resetAllMocks();
    config.get.mockReturnValue(tasks);
    verifier.verify.mockResolvedValue({
      email: tasks.serviceAccountEmail,
      email_verified: true,
    });
  });

  it('lets the scheduler service account through', async () => {
    await expect(guard.canActivate(contextFor(request))).resolves.toBe(true);
  });

  it.each([
    ['another Google account', { email: 'someone@gmail.com' }],
    ['an unverified email', { email_verified: false }],
  ])('denies %s', async (_case, claims) => {
    verifier.verify.mockResolvedValue({
      email: tasks.serviceAccountEmail,
      email_verified: true,
      ...claims,
    });

    await expect(guard.canActivate(contextFor(request))).rejects.toMatchObject({
      code: 'PERMISSION_DENIED',
    });
  });

  it('denies a token that does not verify', async () => {
    verifier.verify.mockRejectedValue(new Error('bad audience'));

    await expect(guard.canActivate(contextFor(request))).rejects.toMatchObject({
      code: 'PERMISSION_DENIED',
    });
  });

  it('denies a call without a token', async () => {
    await expect(
      guard.canActivate(contextFor({ headers: {} })),
    ).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
  });

  it('denies every call while tasks are not configured', async () => {
    config.get.mockReturnValue(null);

    await expect(guard.canActivate(contextFor(request))).rejects.toMatchObject({
      code: 'PERMISSION_DENIED',
    });
    expect(verifier.verify).not.toHaveBeenCalled();
  });
});
