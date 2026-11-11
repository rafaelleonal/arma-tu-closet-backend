import { mock } from 'jest-mock-extended';
import type { TokenVerifier } from '../../shared/auth/token-verifier';
import { secondsAgo } from '../../shared/testing/token-factory';
import { AuthRepository } from './auth.repository';
import {
  AuthService,
  extractBearerToken,
  lastAuthentication,
} from './auth.service';

const userId = '6f0c2f4e-8a55-4c1b-9d3e-2b7a1c9e4f10';

describe('AuthService', () => {
  const verifier = mock<TokenVerifier>();
  const accounts = mock<AuthRepository>();
  const service = new AuthService(verifier, accounts);

  beforeEach(() => {
    jest.resetAllMocks();
    verifier.verify.mockResolvedValue({ sub: userId });
    accounts.findOrCreateAccount.mockResolvedValue({
      deletionRequestedAt: null,
    });
  });

  it('identifies the person by the subject of a verified token', async () => {
    const user = await service.authenticate('token');

    expect(user.id).toBe(userId);
    expect(accounts.findOrCreateAccount).toHaveBeenCalledWith(userId);
  });

  it('asks for a session when there is no token', async () => {
    await expect(service.authenticate(null)).rejects.toMatchObject({
      code: 'AUTH_REQUIRED',
    });
    expect(accounts.findOrCreateAccount).not.toHaveBeenCalled();
  });

  it('asks for a session when the token does not verify', async () => {
    verifier.verify.mockRejectedValue(new Error('signature mismatch'));

    await expect(service.authenticate('token')).rejects.toMatchObject({
      code: 'AUTH_REQUIRED',
    });
    expect(accounts.findOrCreateAccount).not.toHaveBeenCalled();
  });

  it('refuses a subject that is not an account identifier', async () => {
    verifier.verify.mockResolvedValue({ sub: "1'; DROP TABLE users;--" });

    await expect(service.authenticate('token')).rejects.toMatchObject({
      code: 'AUTH_REQUIRED',
    });
    expect(accounts.findOrCreateAccount).not.toHaveBeenCalled();
  });

  it('refuses an anonymous session', async () => {
    verifier.verify.mockResolvedValue({ sub: userId, is_anonymous: true });

    await expect(service.authenticate('token')).rejects.toMatchObject({
      code: 'AUTH_REQUIRED',
    });
  });

  it('refuses a still-valid token once the account asked to be deleted', async () => {
    accounts.findOrCreateAccount.mockResolvedValue({
      deletionRequestedAt: new Date(),
    });

    await expect(service.authenticate('token')).rejects.toMatchObject({
      code: 'ACCOUNT_DELETED',
    });
  });

  it('takes no permission from the claims of the token', async () => {
    verifier.verify.mockResolvedValue({
      sub: userId,
      role: 'service_role',
      app_metadata: { admin: true },
    });

    const user = await service.authenticate('token');

    expect(Object.keys(user).sort()).toEqual(['authenticatedAt', 'id']);
  });
});

describe('lastAuthentication', () => {
  it('uses the most recent sign-in of the session', () => {
    const recent = secondsAgo(60);
    const claims = {
      amr: [
        { method: 'otp', timestamp: secondsAgo(3600) },
        { method: 'oauth', timestamp: recent },
      ],
    };

    expect(lastAuthentication(claims)).toEqual(new Date(recent * 1000));
  });

  it('does not count a token refresh as a sign-in', () => {
    const signIn = secondsAgo(7200);
    const claims = {
      amr: [
        { method: 'oauth', timestamp: signIn },
        { method: 'token_refresh', timestamp: secondsAgo(5) },
      ],
    };

    expect(lastAuthentication(claims)).toEqual(new Date(signIn * 1000));
  });

  it.each([undefined, 'otp', [], [{ method: 'otp' }], [null, 42]])(
    'is unknown when amr is %p',
    (amr) => {
      expect(lastAuthentication({ amr })).toBeNull();
    },
  );
});

describe('extractBearerToken', () => {
  it('reads the token of a Bearer header', () => {
    expect(extractBearerToken('Bearer abc.def.ghi')).toBe('abc.def.ghi');
  });

  it.each([undefined, '', 'abc.def.ghi', 'Basic abc', 'Bearer', 'Bearer a b'])(
    'finds no token in %p',
    (header) => {
      expect(extractBearerToken(header)).toBeNull();
    },
  );
});
