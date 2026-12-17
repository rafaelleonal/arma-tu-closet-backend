import { randomUUID } from 'node:crypto';
import type {
  GarmentAnalysisProvider,
  OutfitChoiceProvider,
} from '../../src/modules/ai/providers/ai-provider';
import {
  syntheticJpeg,
  syntheticPng,
  toDataUrl,
} from '../../src/shared/testing/synthetic-images';
import { resetDatabase } from '../support/database';
import { bearer, createTestApp, type TestApp } from '../support/test-app';

// Both functions on, with small limits. Read when the app is created.
Object.assign(process.env, {
  FEATURE_GARMENT_ANALYSIS: 'true',
  FEATURE_OUTFIT_CHOICE: 'true',
  AI_RATE_PER_MINUTE: '8',
  AI_GARMENT_DAILY_LIMIT: '5',
  AI_OUTFIT_DAILY_LIMIT: '1000',
  // Fixed here so the spend-cap test does not depend on the default model.
  AI_GARMENT_RESERVE_MICROUSD: '2000',
  AI_OUTFIT_RESERVE_MICROUSD: '17000',
});

const NOW = new Date('2026-11-11T12:00:10Z');
const TODAY = 'day:2026-11-11';
const DAILY_BUDGET = 2_000_000;
/** What the fake providers report as the cost of each call. */
const GARMENT_COST = 130;
const OUTFIT_COST = 4_900;

const suggestion = {
  name: 'Camisa de lino',
  category: 'top',
  colors: ['azul'],
};
const piece = {
  category: 'top',
  colors: ['negro'],
  styles: ['minimal'],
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
  preferredColors: ['azul'],
  preferredStyles: ['classic'],
  candidates: [
    [piece, { ...piece, category: 'bottom' }, { ...piece, category: 'shoes' }],
    [
      { ...piece, category: 'one-piece' },
      { ...piece, category: 'shoes' },
    ],
  ],
};
const photo = { imageDataUrl: toDataUrl(syntheticJpeg()) };

describe('AI endpoints', () => {
  let t: TestApp;
  const garment = {
    id: 'simulated',
    analyze: jest.fn(),
  } as jest.Mocked<GarmentAnalysisProvider>;
  const outfit = {
    id: 'simulated',
    choose: jest.fn(),
  } as jest.Mocked<OutfitChoiceProvider>;

  const key = () => randomUUID();
  const grant = (token: string, fn: string) =>
    t
      .api()
      .put(`/api/consents/${fn}`)
      .set(bearer(token))
      .send({ provider: 'simulated' });
  /** A signed-in person who allowed both functions. */
  const person = async () => {
    const userId = randomUUID();
    const token = await t.sessionToken(userId);
    await grant(token, 'garment-analysis').expect(200);
    await grant(token, 'outfit-choice').expect(200);
    return { userId, token };
  };
  const analyze = (
    token: string,
    idempotencyKey = key(),
    body: object = photo,
  ) =>
    t
      .api()
      .post('/api/garment-analysis')
      .set(bearer(token))
      .set('Idempotency-Key', idempotencyKey)
      .send(body);
  const choose = (
    token: string,
    idempotencyKey = key(),
    body: object = outfits,
  ) =>
    t
      .api()
      .post('/api/outfit-choice')
      .set(bearer(token))
      .set('Idempotency-Key', idempotencyKey)
      .send(body);
  const usageOf = async (userId: string, fn: string, period = TODAY) =>
    (
      await t.owner.query<{ used: number; reserved: number }>(
        'SELECT used, reserved FROM ai_usage WHERE user_id = $1 AND function = $2 AND period = $3',
        [userId, fn, period],
      )
    ).rows[0];
  const spentToday = async () => {
    const { rows } = await t.owner.query<{ reserved: string; actual: string }>(
      'SELECT reserved_microusd AS reserved, actual_microusd AS actual FROM ai_spend WHERE period = $1',
      [TODAY],
    );
    return rows[0]
      ? { reserved: Number(rows[0].reserved), actual: Number(rows[0].actual) }
      : null;
  };

  beforeAll(async () => {
    // Only the clock is fixed, so quota windows are known; I/O timers stay real.
    jest.useFakeTimers({
      now: NOW,
      doNotFake: [
        'nextTick',
        'setImmediate',
        'clearImmediate',
        'setInterval',
        'clearInterval',
        'setTimeout',
        'clearTimeout',
        'queueMicrotask',
        'hrtime',
        'performance',
      ],
    });
    t = await createTestApp({ garment, outfit });
  });
  beforeEach(async () => {
    jest.setSystemTime(NOW);
    garment.analyze.mockReset().mockResolvedValue({
      output: { status: 'ok', suggestion },
      usage: { inputTokens: 1_100, outputTokens: 40 },
      costMicroUsd: 130,
    });
    outfit.choose.mockReset().mockResolvedValue({
      output: { index: 1 },
      usage: { inputTokens: 1_450, outputTokens: 200 },
      costMicroUsd: 4_900,
    });
    await resetDatabase(t.owner);
  });
  afterAll(async () => {
    await t.close();
    jest.useRealTimers();
  });

  describe('session and permission', () => {
    it.each(['/api/garment-analysis', '/api/outfit-choice'])(
      'asks for a session on %s',
      async (path) => {
        const response = await t.api().post(path).send(photo).expect(401);

        expect(response.body.code).toBe('AUTH_REQUIRED');
      },
    );

    it('sends nothing to the provider without the person’s permission', async () => {
      const userId = randomUUID();
      const token = await t.sessionToken(userId);

      const response = await analyze(token).expect(403);

      expect(response.body.code).toBe('CONSENT_REQUIRED');
      expect(garment.analyze).not.toHaveBeenCalled();
      expect(await usageOf(userId, 'garment-analysis')).toBeUndefined();
    });

    it('names the provider, records the permission and lets it be withdrawn', async () => {
      const token = await t.sessionToken(randomUUID());

      const before = await t
        .api()
        .get('/api/consents')
        .set(bearer(token))
        .expect(200);
      expect(before.body.consents).toEqual([
        {
          function: 'garment-analysis',
          provider: 'simulated',
          granted: false,
          grantedAt: null,
        },
        {
          function: 'outfit-choice',
          provider: 'simulated',
          granted: false,
          grantedAt: null,
        },
      ]);

      await grant(token, 'garment-analysis').expect(200);
      await analyze(token).expect(200);
      await choose(token).expect(403);

      const withdrawn = await t
        .api()
        .delete('/api/consents/garment-analysis')
        .set(bearer(token))
        .expect(200);
      expect(withdrawn.body.granted).toBe(false);
      await analyze(token).expect(403);
    });

    it('does not let one person’s permission cover another', async () => {
      await person();
      const stranger = await t.sessionToken(randomUUID());

      await analyze(stranger).expect(403);
    });

    it.each([
      [
        'a provider that is not the one in use',
        '/api/consents/garment-analysis',
        { provider: 'openrouter:google' },
        409,
        'CONSENT_PROVIDER_MISMATCH',
      ],
      [
        'a function that does not exist',
        '/api/consents/face-analysis',
        { provider: 'simulated' },
        404,
        'NOT_FOUND',
      ],
      [
        'a body with unknown fields',
        '/api/consents/outfit-choice',
        { provider: 'simulated', userId: randomUUID() },
        400,
        'VALIDATION_FAILED',
      ],
    ])(
      'refuses a permission for %s',
      async (_case, path, body, status, code) => {
        const token = await t.sessionToken(randomUUID());

        const response = await t
          .api()
          .put(path)
          .set(bearer(token))
          .send(body)
          .expect(status);

        expect(response.body.code).toBe(code);
      },
    );
  });

  describe('garment analysis', () => {
    it('returns a proposal and nothing else, and books its real cost', async () => {
      const { userId, token } = await person();

      const response = await analyze(token).expect(200);

      expect(response.body).toEqual({ suggestion });
      const [image] = garment.analyze.mock.calls[0];
      expect(image.mediaType).toBe('image/jpeg');
      expect(Buffer.from(image.bytes).equals(syntheticJpeg())).toBe(true);
      expect(await usageOf(userId, 'garment-analysis')).toEqual({
        used: 1,
        reserved: 0,
      });
      expect(await spentToday()).toEqual({ reserved: 0, actual: GARMENT_COST });
    });

    it.each([
      [
        'bytes that contradict the declared format',
        { imageDataUrl: toDataUrl(syntheticPng(), 'image/jpeg') },
        400,
        'IMAGE_INVALID',
      ],
      [
        'a field beside the photo',
        { ...photo, category: 'top' },
        400,
        'VALIDATION_FAILED',
      ],
      [
        'a photo over 1.5 MiB',
        { imageDataUrl: `data:image/jpeg;base64,${'A'.repeat(2_097_156)}` },
        413,
        'IMAGE_TOO_LARGE',
      ],
      [
        'a body over the route limit',
        { imageDataUrl: 'A'.repeat(3_000_000) },
        413,
        'PAYLOAD_TOO_LARGE',
      ],
    ])(
      'rejects %s without spending anything',
      async (_case, body, status, code) => {
        const { userId, token } = await person();

        const response = await analyze(token, key(), body).expect(status);

        expect(response.body.code).toBe(code);
        expect(garment.analyze).not.toHaveBeenCalled();
        expect(await usageOf(userId, 'garment-analysis')).toBeUndefined();
        expect(await spentToday()).toBeNull();
      },
    );

    it('asks for an Idempotency-Key', async () => {
      const { token } = await person();

      const response = await t
        .api()
        .post('/api/garment-analysis')
        .set(bearer(token))
        .send(photo)
        .expect(400);

      expect(response.body.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
      expect(garment.analyze).not.toHaveBeenCalled();
    });

    it('explains a photo that is not one clear garment, and counts the call', async () => {
      const { userId, token } = await person();
      garment.analyze.mockResolvedValue({
        output: { status: 'multiple_garments', suggestion: null },
        usage: { inputTokens: 1_100, outputTokens: 10 },
        costMicroUsd: 115,
      });

      const response = await analyze(token).expect(422);

      expect(response.body.code).toBe('GARMENT_MULTIPLE');
      expect(await usageOf(userId, 'garment-analysis')).toEqual({
        used: 1,
        reserved: 0,
      });
    });

    it('does not analyze or charge twice for a retry with the same key', async () => {
      const { userId, token } = await person();
      const sameKey = key();
      await analyze(token, sameKey).expect(200);

      const retry = await analyze(token, sameKey).expect(409);

      expect(retry.body.code).toBe('ALREADY_PROCESSED');
      expect(garment.analyze).toHaveBeenCalledTimes(1);
      expect(await usageOf(userId, 'garment-analysis')).toEqual({
        used: 1,
        reserved: 0,
      });
      const kept = await t.owner.query<{ response: unknown }>(
        'SELECT response FROM idempotency_keys',
      );
      expect(kept.rows).toEqual([{ response: null }]);
    });

    it('rejects a proposal with attributes the contract does not allow', async () => {
      const { userId, token } = await person();
      garment.analyze.mockResolvedValue({
        output: {
          status: 'ok',
          suggestion: { ...suggestion, gender: 'mujer' },
        },
        usage: { inputTokens: 1_100, outputTokens: 40 },
        costMicroUsd: 130,
      });

      const response = await analyze(token).expect(502);

      expect(response.body).toEqual({
        code: 'AI_UNAVAILABLE',
        message: expect.any(String),
      });
      expect(await usageOf(userId, 'garment-analysis')).toEqual({
        used: 0,
        reserved: 0,
      });
    });
  });

  describe('outfit choice', () => {
    it('returns the index of one of the outfits that were sent', async () => {
      const { token } = await person();

      const response = await choose(token).expect(200);

      expect(response.body).toEqual({ index: 1 });
      expect(outfit.choose.mock.calls[0][0]).toEqual(outfits);
      expect(await spentToday()).toEqual({ reserved: 0, actual: OUTFIT_COST });
    });

    it('answers a retry with the same result, calling and charging once', async () => {
      const { userId, token } = await person();
      const sameKey = key();
      await choose(token, sameKey).expect(200);
      outfit.choose.mockResolvedValue({
        output: { index: 0 },
        usage: null,
        costMicroUsd: null,
      });

      const retry = await choose(token, sameKey).expect(200);

      expect(retry.body).toEqual({ index: 1 });
      expect(outfit.choose).toHaveBeenCalledTimes(1);
      expect(await usageOf(userId, 'outfit-choice')).toEqual({
        used: 1,
        reserved: 0,
      });
      expect(await spentToday()).toEqual({ reserved: 0, actual: OUTFIT_COST });
    });

    it('refuses a key reused with different content', async () => {
      const { token } = await person();
      const sameKey = key();
      await choose(token, sameKey).expect(200);

      const response = await choose(token, sameKey, {
        ...outfits,
        raining: true,
      }).expect(409);

      expect(response.body.code).toBe('IDEMPOTENCY_KEY_CONFLICT');
      expect(outfit.choose).toHaveBeenCalledTimes(1);
    });

    it.each([
      [
        'a garment name',
        {
          ...outfits,
          candidates: [
            [{ ...piece, name: 'Mi camisa' }, piece],
            [piece, piece],
          ],
        },
      ],
      ['a single outfit', { ...outfits, candidates: [[piece, piece]] }],
      ['an owner', { ...outfits, userId: randomUUID() }],
    ])('rejects a request with %s', async (_case, body) => {
      const { token } = await person();

      const response = await choose(token, key(), body).expect(400);

      expect(response.body.code).toBe('VALIDATION_FAILED');
      expect(outfit.choose).not.toHaveBeenCalled();
    });

    it('rejects a choice outside the list, gives the quota back and allows a retry', async () => {
      const { userId, token } = await person();
      const sameKey = key();
      outfit.choose.mockResolvedValueOnce({
        output: { index: 4 },
        usage: { inputTokens: 1_450, outputTokens: 200 },
        costMicroUsd: 4_900,
      });

      const failed = await choose(token, sameKey).expect(502);
      expect(failed.body.code).toBe('AI_UNAVAILABLE');
      expect(await usageOf(userId, 'outfit-choice')).toEqual({
        used: 0,
        reserved: 0,
      });

      await choose(token, sameKey).expect(200, { index: 1 });
      expect(await usageOf(userId, 'outfit-choice')).toEqual({
        used: 1,
        reserved: 0,
      });
    });
  });

  describe('limits', () => {
    it('answers 429 with the wait once the daily quota is used', async () => {
      const { token } = await person();
      const other = await person();
      for (let call = 0; call < 5; call += 1) await analyze(token).expect(200);

      const response = await analyze(token).expect(429);

      expect(response.body.code).toBe('QUOTA_EXCEEDED');
      expect(Number(response.headers['retry-after'])).toBe(12 * 3600 - 10);
      expect(garment.analyze).toHaveBeenCalledTimes(5);
      await analyze(other.token).expect(200);
    });

    it('answers 429 once the per-minute rate is used, across functions', async () => {
      const { token } = await person();
      for (let call = 0; call < 4; call += 1) {
        await choose(token).expect(200);
        await analyze(token).expect(200);
      }

      const response = await choose(token).expect(429);

      expect(response.body.code).toBe('RATE_LIMITED');
      expect(Number(response.headers['retry-after'])).toBe(50);
      jest.setSystemTime(new Date(NOW.getTime() + 60_000));
      await choose(token).expect(200);
    });

    it('never passes the quota when 30 requests arrive at the same time', async () => {
      const { userId, token } = await person();

      const responses = await Promise.all(
        Array.from({ length: 30 }, () => analyze(token)),
      );

      const statuses = responses.map((response) => response.status);
      expect(statuses.filter((status) => status === 200)).toHaveLength(5);
      expect(statuses.filter((status) => status === 429)).toHaveLength(25);
      expect(garment.analyze).toHaveBeenCalledTimes(5);
      expect(await usageOf(userId, 'garment-analysis')).toEqual({
        used: 5,
        reserved: 0,
      });
      expect(await spentToday()).toEqual({
        reserved: 0,
        actual: 5 * GARMENT_COST,
      });
    });

    it('pauses a function at the spend cap, in the endpoint and in /api/status', async () => {
      const { token } = await person();
      const enabledBefore = await t.api().get('/api/status').expect(200);
      expect(enabledBefore.body.features).toEqual({
        garmentAnalysis: { enabled: true },
        outfitChoice: { enabled: true },
        tryOn: { enabled: false, route: null },
      });
      await t.owner.query(
        "INSERT INTO ai_spend (period, actual_microusd, expires_at) VALUES ($1, $2, now() + interval '35 days')",
        [TODAY, DAILY_BUDGET - 5_000],
      );

      const response = await choose(token).expect(503);

      expect(response.body.code).toBe('AI_BUDGET_EXHAUSTED');
      expect(Number(response.headers['retry-after'])).toBeGreaterThan(0);
      expect(outfit.choose).not.toHaveBeenCalled();
      // A garment call still fits in what is left of the budget.
      await analyze(token).expect(200);

      jest.setSystemTime(new Date(NOW.getTime() + 16_000));
      const afterCap = await t.api().get('/api/status').expect(200);
      expect(afterCap.body.features).toEqual({
        garmentAnalysis: { enabled: true },
        outfitChoice: { enabled: false },
        tryOn: { enabled: false, route: null },
      });
    });

    it('lets only the scheduler purge expired counters', async () => {
      const { token } = await person();
      await analyze(token).expect(200);
      await t.owner.query(
        "UPDATE ai_usage SET expires_at = now() - interval '1 minute'",
      );
      // The app runs on a fixed clock; the purge reads the real one.
      await t.owner.query(
        "UPDATE ai_spend SET expires_at = now() + interval '1 day'",
      );

      await t
        .api()
        .post('/api/internal/tasks/usage-cleanup')
        .set(bearer(token))
        .expect(403);
      await t
        .api()
        .post('/api/internal/tasks/usage-cleanup')
        .set(bearer(await t.schedulerToken()))
        .expect(200, { purged: 3 });
    });
  });

  describe('account deletion', () => {
    it('erases permissions, counters and keys together with the account', async () => {
      const { userId, token } = await person();
      await analyze(token).expect(200);
      await choose(token).expect(200);

      await t
        .api()
        .delete('/api/me')
        .set(bearer(token))
        .expect(200, { status: 'deleted' });

      for (const table of ['ai_consents', 'ai_usage', 'idempotency_keys']) {
        const { rows } = await t.owner.query(
          `SELECT 1 FROM ${table} WHERE user_id = $1`,
          [userId],
        );
        expect(rows).toEqual([]);
      }
      await analyze(token).expect(401);
    });
  });

  describe('logs', () => {
    it('never contain the photo, the proposal, the token or the account', async () => {
      const canary = 'canary-4f1d';
      const { userId, token } = await person();
      const canaryPhoto = { imageDataUrl: toDataUrl(syntheticJpeg(canary)) };
      const encodedPhoto = canaryPhoto.imageDataUrl.split(',')[1];
      const firstLine = t.logLines.length;

      garment.analyze.mockResolvedValueOnce({
        output: { status: 'ok', suggestion: { ...suggestion, name: canary } },
        usage: { inputTokens: 1_100, outputTokens: 40 },
        costMicroUsd: 130,
      });
      await analyze(token, key(), canaryPhoto).expect(200);
      // The shape of the AI SDK's APICallError: the request rides on the error.
      garment.analyze.mockRejectedValueOnce(
        Object.assign(
          new Error(`provider rejected ${canaryPhoto.imageDataUrl}`),
          {
            requestBodyValues: { input: [{ image: canaryPhoto.imageDataUrl }] },
            responseBody: `{"error":"${canary}"}`,
          },
        ),
      );
      await analyze(token, key(), canaryPhoto).expect(502);
      await choose(token, key(), { ...outfits, note: canary }).expect(400);

      const logs = t.logLines.slice(firstLine).join('');
      expect(logs).toContain('"type":"ai_call"');
      expect(logs).toContain('"outcome":"failed"');
      expect(logs).toContain('"errorCode":"AI_PROVIDER_FAILED"');
      for (const secret of [canary, encodedPhoto, token, userId])
        expect(logs).not.toContain(secret);
    });
  });
});
