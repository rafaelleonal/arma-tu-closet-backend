import {
  createRemoteJWKSet,
  jwtVerify,
  type JWTPayload,
  type JWTVerifyGetKey,
} from 'jose';

export interface TokenExpectations {
  issuer: string;
  audience: string;
  algorithms: string[];
}

export interface TokenVerifier {
  /** Resolves with the claims of a valid token and rejects otherwise. */
  verify(token: string): Promise<JWTPayload>;
}

const JWKS_TIMEOUT_MS = 5_000;

/**
 * Checks signature, allowed algorithm, issuer, audience and expiry against a
 * JWKS. `sub` and `exp` are mandatory: a token without them is not a session.
 */
export class JwksTokenVerifier implements TokenVerifier {
  constructor(
    private readonly keySet: JWTVerifyGetKey,
    private readonly expected: TokenExpectations,
  ) {}

  static fromRemote(
    jwksUrl: string,
    expected: TokenExpectations,
  ): JwksTokenVerifier {
    const keySet = createRemoteJWKSet(new URL(jwksUrl), {
      timeoutDuration: JWKS_TIMEOUT_MS,
    });
    return new JwksTokenVerifier(keySet, expected);
  }

  async verify(token: string): Promise<JWTPayload> {
    const { payload } = await jwtVerify(token, this.keySet, {
      issuer: this.expected.issuer,
      audience: this.expected.audience,
      algorithms: this.expected.algorithms,
      requiredClaims: ['sub', 'exp'],
    });
    return payload;
  }
}
