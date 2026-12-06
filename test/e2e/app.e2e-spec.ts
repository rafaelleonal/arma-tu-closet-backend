import { randomUUID } from 'node:crypto';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import type { Pool } from 'pg';
import request from 'supertest';
import { AppModule } from '../../src/app.module';
import { configureApp } from '../../src/app.setup';
import {
  TASK_TOKEN_VERIFIER,
  USER_TOKEN_VERIFIER,
} from '../../src/modules/auth/auth.tokens';
import {
  IDENTITY_ADMIN,
  IdentityAdminError,
} from '../../src/modules/users/identity-admin';
import { JwksTokenVerifier } from '../../src/shared/auth/token-verifier';
import {
  syntheticJpeg,
  toDataUrl,
} from '../../src/shared/testing/synthetic-images';
import {
  createTestIssuer,
  secondsAgo,
  type TestIssuer,
} from '../../src/shared/testing/token-factory';
import { createOwnerPool, resetDatabase } from '../support/database';
import { TEST_AUTH, TEST_TASKS } from '../support/environment';

describe('API', () => {
  let app: NestExpressApplication;
  let owner: Pool;
  let sessions: TestIssuer;
  let scheduler: TestIssuer;
  const identityAdmin = { deleteUser: jest.fn<Promise<void>, [string]>() };
  /** Every line the API writes during the suite, kept out of the test output. */
  const logLines: string[] = [];

  const sessionToken = (
    userId: string,
    signedInSecondsAgo = 30,
    extra: Record<string, unknown> = {},
  ) =>
    sessions.sign({
      iss: TEST_AUTH.issuer,
      aud: TEST_AUTH.audience,
      sub: userId,
      amr: [{ method: 'oauth', timestamp: secondsAgo(signedInSecondsAgo) }],
      ...extra,
    });
  const schedulerToken = (email = TEST_TASKS.serviceAccountEmail) =>
    scheduler.sign({
      iss: 'https://accounts.google.com',
      aud: TEST_TASKS.audience,
      sub: '1234567890',
      email,
      email_verified: true,
    });
  const api = () => request(app.getHttpServer());
  const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

  beforeAll(async () => {
    jest.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      logLines.push(String(chunk));
      return true;
    });
    sessions = await createTestIssuer('ES256');
    scheduler = await createTestIssuer('RS256');
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(USER_TOKEN_VERIFIER)
      .useValue(
        new JwksTokenVerifier(sessions.keySet, {
          ...TEST_AUTH,
          algorithms: ['ES256', 'RS256'],
        }),
      )
      .overrideProvider(TASK_TOKEN_VERIFIER)
      .useValue(
        new JwksTokenVerifier(scheduler.keySet, {
          issuer: 'https://accounts.google.com',
          audience: TEST_TASKS.audience,
          algorithms: ['RS256'],
        }),
      )
      .overrideProvider(IDENTITY_ADMIN)
      .useValue(identityAdmin)
      .compile();
    app = moduleRef.createNestApplication<NestExpressApplication>({
      bodyParser: false,
      logger: false,
    });
    configureApp(app);
    await app.init();
    owner = createOwnerPool();
  });
  beforeEach(async () => {
    identityAdmin.deleteUser.mockReset().mockResolvedValue();
    await resetDatabase(owner);
  });
  afterAll(async () => {
    await app.close();
    await owner.end();
    jest.restoreAllMocks();
  });

  describe('without a session', () => {
    it('reports status with every cloud function switched off', async () => {
      const response = await api().get('/api/status').expect(200);

      expect(response.body).toEqual({
        status: 'ok',
        version: 'test',
        features: {
          garmentAnalysis: { enabled: false },
          outfitChoice: { enabled: false },
          tryOn: { enabled: false, route: null },
        },
      });
    });

    it('reports health through the runtime database role', async () => {
      await api().get('/api/health').expect(200, { database: 'ok' });
    });

    it('answers an unknown route with a generic 404', async () => {
      const response = await api().get('/api/closet').expect(404);

      expect(response.body.code).toBe('NOT_FOUND');
    });

    it('rejects a body over the size limit before reading it all', async () => {
      const response = await api()
        .post('/api/internal/tasks/account-deletions')
        .send({ padding: 'x'.repeat(200_000) })
        .expect(413);

      expect(response.body.code).toBe('PAYLOAD_TOO_LARGE');
    });

    it('rejects malformed JSON without echoing it', async () => {
      const response = await api()
        .post('/api/internal/tasks/account-deletions')
        .set('Content-Type', 'application/json')
        .send('{"canary-4f1d":')
        .expect(400);

      expect(response.body.code).toBe('VALIDATION_FAILED');
      expect(JSON.stringify(response.body)).not.toContain('canary-4f1d');
    });
  });

  describe('sessions', () => {
    it('asks for a session on a private route', async () => {
      const response = await api().get('/api/me').expect(401);

      expect(response.body.code).toBe('AUTH_REQUIRED');
    });

    it.each([
      [
        'is expired',
        () =>
          sessions.sign(
            {
              iss: TEST_AUTH.issuer,
              aud: TEST_AUTH.audience,
              sub: randomUUID(),
            },
            '-1m',
          ),
      ],
      [
        'was issued for another audience',
        () => sessionToken(randomUUID(), 30, { aud: 'anon' }),
      ],
      [
        'comes from another issuer',
        () => sessionToken(randomUUID(), 30, { iss: 'https://evil.test' }),
      ],
      [
        'is anonymous',
        () => sessionToken(randomUUID(), 30, { is_anonymous: true }),
      ],
      [
        'is signed by an unknown key',
        async () =>
          (await createTestIssuer()).sign({
            iss: TEST_AUTH.issuer,
            aud: TEST_AUTH.audience,
            sub: randomUUID(),
          }),
      ],
      ['belongs to the scheduler', () => schedulerToken()],
    ])('rejects a token that %s', async (_case, makeToken) => {
      const response = await api()
        .get('/api/me')
        .set(bearer(await makeToken()))
        .expect(401);

      expect(response.body.code).toBe('AUTH_REQUIRED');
      expect((await owner.query('SELECT 1 FROM users')).rowCount).toBe(0);
    });

    it('creates the account on the first request of a verified session', async () => {
      const userId = randomUUID();

      const response = await api()
        .get('/api/me')
        .set(bearer(await sessionToken(userId)))
        .expect(200);

      expect(response.body.id).toBe(userId);
      expect(Date.parse(response.body.createdAt as string)).not.toBeNaN();
    });

    it('answers each person with their own account, whatever the body says', async () => {
      const [ana, beto] = [randomUUID(), randomUUID()];
      await api()
        .get('/api/me')
        .set(bearer(await sessionToken(ana)));

      const response = await api()
        .get('/api/me')
        .query({ userId: ana })
        .set(bearer(await sessionToken(beto)))
        .expect(200);

      expect(response.body.id).toBe(beto);
    });
  });

  describe('cloud functions switched off', () => {
    const piece = {
      category: 'top',
      colors: [],
      styles: [],
      warmth: 1,
      rainReady: false,
      fitsOccasion: true,
      wornRecently: false,
      wearMore: false,
    };
    const outfits = {
      occasion: 'casual',
      temperatureC: 18,
      raining: false,
      preferredColors: [],
      preferredStyles: [],
      candidates: [
        [piece, piece],
        [piece, piece],
      ],
    };

    it.each([
      ['/api/garment-analysis', { imageDataUrl: toDataUrl(syntheticJpeg()) }],
      ['/api/outfit-choice', outfits],
    ])(
      'answers %s as unavailable, so the app keeps the manual path',
      async (path, body) => {
        const response = await api()
          .post(path)
          .set(bearer(await sessionToken(randomUUID())))
          .set('Idempotency-Key', randomUUID())
          .send(body)
          .expect(503);

        expect(response.body.code).toBe('FEATURE_DISABLED');
        expect((await owner.query('SELECT 1 FROM ai_usage')).rowCount).toBe(0);
      },
    );
  });

  describe('account deletion', () => {
    it('asks to sign in again when the sign-in is older than ten minutes', async () => {
      const userId = randomUUID();
      const token = await sessionToken(userId, 11 * 60);

      const response = await api()
        .delete('/api/me')
        .set(bearer(token))
        .expect(403);

      expect(response.body.code).toBe('REAUTHENTICATION_REQUIRED');
      expect(identityAdmin.deleteUser).not.toHaveBeenCalled();
      await api().get('/api/me').set(bearer(token)).expect(200);
    });

    it('deletes the identity and refuses the token that is still valid', async () => {
      const userId = randomUUID();
      const token = await sessionToken(userId);

      await api()
        .delete('/api/me')
        .set(bearer(token))
        .expect(200, { status: 'deleted' });

      expect(identityAdmin.deleteUser).toHaveBeenCalledWith(userId);
      const response = await api()
        .get('/api/me')
        .set(bearer(token))
        .expect(401);
      expect(response.body.code).toBe('ACCOUNT_DELETED');
    });

    it('blocks the account at once and finishes later when the provider fails', async () => {
      const userId = randomUUID();
      const token = await sessionToken(userId);
      identityAdmin.deleteUser.mockRejectedValueOnce(
        new IdentityAdminError('status 503'),
      );

      await api()
        .delete('/api/me')
        .set(bearer(token))
        .expect(200, { status: 'pending' });
      await api().get('/api/me').set(bearer(token)).expect(401);

      await api()
        .post('/api/internal/tasks/account-deletions')
        .set(bearer(await schedulerToken()))
        .expect(200, { completed: 1, stillPending: 0, purged: 0 });
      expect(identityAdmin.deleteUser).toHaveBeenCalledTimes(2);
    });

    it('removes the row once the tombstone expires, and not before', async () => {
      const userId = randomUUID();
      await api()
        .delete('/api/me')
        .set(bearer(await sessionToken(userId)))
        .expect(200);
      const runTask = async () =>
        api()
          .post('/api/internal/tasks/account-deletions')
          .set(bearer(await schedulerToken()));

      expect((await runTask()).body.purged).toBe(0);
      await owner.query(
        "UPDATE users SET identity_deleted_at = now() - interval '25 hours'",
      );
      expect((await runTask()).body.purged).toBe(1);
      expect((await owner.query('SELECT 1 FROM users')).rowCount).toBe(0);
    });
  });

  describe('scheduled tasks', () => {
    it.each([
      ['no token', () => Promise.resolve(null)],
      ['a person session', () => sessionToken(randomUUID())],
      [
        'another service account',
        () => schedulerToken('other@project.iam.gserviceaccount.com'),
      ],
    ])('denies %s', async (_case, makeToken) => {
      const token = await makeToken();

      const response = await api()
        .post('/api/internal/tasks/account-deletions')
        .set(token ? bearer(token) : {})
        .expect(403);

      expect(response.body.code).toBe('PERMISSION_DENIED');
    });
  });

  describe('logs', () => {
    it('never contain the token, the account or the request content', async () => {
      const canary = 'canary-4f1d';
      const userId = randomUUID();
      const token = await sessionToken(userId);
      const firstLine = logLines.length;

      await api()
        .get('/api/me')
        .query({ note: canary })
        .set(bearer(token))
        .set('X-App-Version', canary);
      await api().get(`/api/${canary}`).set(bearer(token));
      await api().delete('/api/me').set(bearer(token)).send({ reason: canary });
      await api()
        .post('/api/internal/tasks/account-deletions')
        .send(`{"${canary}":`)
        .set('Content-Type', 'application/json');

      const written = logLines.slice(firstLine);
      const logs = written.join('');
      expect(written.length).toBeGreaterThanOrEqual(4);
      expect(logs).toContain('"route":"GET /api/me"');
      for (const secret of [canary, token, userId])
        expect(logs).not.toContain(secret);
    });
  });
});
