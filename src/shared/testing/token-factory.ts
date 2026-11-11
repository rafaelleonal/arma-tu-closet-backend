import {
  createLocalJWKSet,
  exportJWK,
  generateKeyPair,
  SignJWT,
  type JWTPayload,
  type JWTVerifyGetKey,
} from 'jose';

export interface TestIssuer {
  keySet: JWTVerifyGetKey;
  sign(claims: JWTPayload, expiresIn?: string): Promise<string>;
}

/** A throwaway signing key and its JWKS, so tests never contact a provider. */
export async function createTestIssuer(
  algorithm: 'ES256' | 'RS256' = 'ES256',
): Promise<TestIssuer> {
  const { publicKey, privateKey } = await generateKeyPair(algorithm);
  const keyId = `test-${algorithm}`;
  const publicJwk = { ...(await exportJWK(publicKey)), kid: keyId };
  return {
    keySet: createLocalJWKSet({ keys: [publicJwk] }),
    sign: (claims, expiresIn = '5m') =>
      new SignJWT(claims)
        .setProtectedHeader({ alg: algorithm, kid: keyId })
        .setIssuedAt()
        .setExpirationTime(expiresIn)
        .sign(privateKey),
  };
}

export function secondsAgo(seconds: number, now = Date.now()): number {
  return Math.floor(now / 1000) - seconds;
}
