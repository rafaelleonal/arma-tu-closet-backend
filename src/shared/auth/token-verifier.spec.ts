import { SignJWT } from 'jose';
import { createTestIssuer, type TestIssuer } from '../testing/token-factory';
import { JwksTokenVerifier } from './token-verifier';

const expected = {
  issuer: 'https://project.supabase.co/auth/v1',
  audience: 'authenticated',
  algorithms: ['ES256'],
};
const claims = {
  iss: expected.issuer,
  aud: expected.audience,
  sub: '6f0c2f4e-8a55-4c1b-9d3e-2b7a1c9e4f10',
};

describe('JwksTokenVerifier', () => {
  let issuer: TestIssuer;
  let verifier: JwksTokenVerifier;

  beforeAll(async () => {
    issuer = await createTestIssuer();
    verifier = new JwksTokenVerifier(issuer.keySet, expected);
  });

  it('returns the claims of a token signed by the expected issuer', async () => {
    const token = await issuer.sign(claims);

    await expect(verifier.verify(token)).resolves.toMatchObject(claims);
  });

  it('rejects a token signed with a key outside the JWKS', async () => {
    const stranger = await createTestIssuer();
    const token = await stranger.sign(claims);

    await expect(verifier.verify(token)).rejects.toThrow();
  });

  it('rejects an expired token', async () => {
    const token = await issuer.sign(claims, '-1m');

    await expect(verifier.verify(token)).rejects.toThrow();
  });

  it('rejects a token issued for another audience', async () => {
    const token = await issuer.sign({ ...claims, aud: 'anon' });

    await expect(verifier.verify(token)).rejects.toThrow();
  });

  it('rejects a token from another issuer', async () => {
    const token = await issuer.sign({ ...claims, iss: 'https://evil.test' });

    await expect(verifier.verify(token)).rejects.toThrow();
  });

  it('rejects a token without a subject', async () => {
    const token = await issuer.sign({ iss: claims.iss, aud: claims.aud });

    await expect(verifier.verify(token)).rejects.toThrow();
  });

  it('rejects a valid signature made with an algorithm that is not allowed', async () => {
    const rsaIssuer = await createTestIssuer('RS256');
    const rsaVerifier = new JwksTokenVerifier(rsaIssuer.keySet, expected);
    const token = await rsaIssuer.sign(claims);

    await expect(rsaVerifier.verify(token)).rejects.toThrow();
  });

  it('rejects a symmetric token, the shape of a legacy API key', async () => {
    const token = await new SignJWT(claims)
      .setProtectedHeader({ alg: 'HS256' })
      .setExpirationTime('5m')
      .sign(new TextEncoder().encode('a-shared-secret-of-enough-length-000'));

    await expect(verifier.verify(token)).rejects.toThrow();
  });

  it('rejects text that is not a token', async () => {
    await expect(verifier.verify('not-a-token')).rejects.toThrow();
  });
});
