import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import type { JWTPayload } from 'jose';
import type { AuthenticatedUser } from '../../shared/auth/authenticated-user';
import type { TokenVerifier } from '../../shared/auth/token-verifier';
import { AppException } from '../../shared/errors/app.exception';
import { AuthRepository } from './auth.repository';
import { USER_TOKEN_VERIFIER } from './auth.tokens';

const UUID_FORMAT =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const TOKEN_REFRESH_METHOD = 'token_refresh';

@Injectable()
export class AuthService {
  constructor(
    @Inject(USER_TOKEN_VERIFIER) private readonly verifier: TokenVerifier,
    private readonly accounts: AuthRepository,
  ) {}

  /**
   * The token proves identity only. What the person may do is read from the
   * database: no claim grants a permission.
   */
  async authenticate(token: string | null): Promise<AuthenticatedUser> {
    if (!token) throw authRequired();
    const claims = await this.verifier.verify(token).catch(() => {
      throw authRequired();
    });
    const userId = claims.sub ?? '';
    if (!UUID_FORMAT.test(userId) || claims.is_anonymous === true)
      throw authRequired();

    const account = await this.accounts.findOrCreateAccount(userId);
    if (account.deletionRequestedAt)
      throw new AppException(HttpStatus.UNAUTHORIZED, 'ACCOUNT_DELETED');

    return { id: userId, authenticatedAt: lastAuthentication(claims) };
  }
}

function authRequired(): AppException {
  return new AppException(HttpStatus.UNAUTHORIZED, 'AUTH_REQUIRED');
}

/**
 * `amr` lists how and when the person signed in. Refreshing a session does not
 * count: a stolen refresh token must not pass for a fresh sign-in.
 */
export function lastAuthentication(claims: JWTPayload): Date | null {
  if (!Array.isArray(claims.amr)) return null;
  const timestamps = (claims.amr as unknown[])
    .filter(
      (entry): entry is { method: string; timestamp: number } =>
        typeof entry === 'object' &&
        entry !== null &&
        typeof (entry as { method?: unknown }).method === 'string' &&
        Number.isFinite((entry as { timestamp?: unknown }).timestamp),
    )
    .filter((entry) => entry.method !== TOKEN_REFRESH_METHOD)
    .map((entry) => entry.timestamp);
  return timestamps.length > 0
    ? new Date(Math.max(...timestamps) * 1000)
    : null;
}

export function extractBearerToken(header: unknown): string | null {
  if (typeof header !== 'string') return null;
  const [scheme, token, ...rest] = header.split(' ');
  return scheme === 'Bearer' && token && rest.length === 0 ? token : null;
}
