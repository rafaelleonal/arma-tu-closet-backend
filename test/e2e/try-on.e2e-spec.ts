import { randomUUID } from 'node:crypto';
import { MAX_TRY_ON_IMAGE_BYTES } from '../../src/modules/ai/contracts/try-on.contract';
import {
  ProviderError,
  type GarmentAnalysisProvider,
  type OutfitChoiceProvider,
  type TryOnProvider,
} from '../../src/modules/ai/providers/ai-provider';
import {
  syntheticJpeg,
  toDataUrl,
} from '../../src/shared/testing/synthetic-images';
import {
  inspectPhoto,
  syntheticPhoto,
} from '../../src/shared/testing/synthetic-photos';
import { resetDatabase } from '../support/database';
import { bearer, createTestApp, type TestApp } from '../support/test-app';

// Only the fitting room is on. Read when the app is created.
Object.assign(process.env, {
  FEATURE_TRY_ON: 'true',
  TRY_ON_DAILY_LIMIT: '4',
  TRY_ON_RESERVE_MICROUSD: '300000',
  // Room for three pictures reserved at the same time.
  TRY_ON_BUDGET_DAILY_MICROUSD: '900000',
});

const NOW = new Date('2026-12-06T12:00:10Z');
const TODAY = 'day:2026-12-06';
const RESERVE = 300_000;
/** What the fake editor reports as the cost of one picture. */
const COST = 41_000;

describe('Fitting room', () => {
  let t: TestApp;
  let photos: { personImageDataUrl: string; garmentImageDataUrl: string };
  let picture: Buffer;
  const garment = {
    id: 'simulated',
    analyze: jest.fn(),
  } as jest.Mocked<GarmentAnalysisProvider>;
  const outfit = {
    id: 'simulated',
    choose: jest.fn(),
  } as jest.Mocked<OutfitChoiceProvider>;
  const editor = {
    id: 'simulated',
    generate: jest.fn(),
  } as jest.Mocked<TryOnProvider>;

  /** The shape the app generates: `tryon-` and 16 characters. */
  const key = () => `tryon-${randomUUID().replace(/-/g, '').slice(0, 16)}`;
  const person = async () => {
    const userId = randomUUID();
    return { userId, token: await t.sessionToken(userId) };
  };
  const tryOn = (
    token: string,
    idempotencyKey: string | null = key(),
    body: object = photos,
  ) => {
    const request = t.api().post('/api/try-ons').set(bearer(token));
    if (idempotencyKey) void request.set('Idempotency-Key', idempotencyKey);
    return request.send(body);
  };
  const usageOf = async (userId: string) =>
    (
      await t.owner.query<{ used: number; reserved: number }>(
        "SELECT used, reserved FROM ai_usage WHERE user_id = $1 AND function = 'try-on' AND period = $2",
        [userId, TODAY],
      )
    ).rows[0];
  const spent = async (period: string) => {
    const { rows } = await t.owner.query<{ reserved: string; actual: string }>(
      'SELECT reserved_microusd AS reserved, actual_microusd AS actual FROM ai_spend WHERE period = $1',
      [period],
    );
    return rows[0]
      ? { reserved: Number(rows[0].reserved), actual: Number(rows[0].actual) }
      : null;
  };
  const answer = () => ({
    output: { status: 'image', bytes: picture },
    usage: { inputTokens: 620, outputTokens: 1_290 },
    costMicroUsd: COST,
  });

  beforeAll(async () => {
    photos = {
      personImageDataUrl: toDataUrl(await syntheticPhoto()),
      garmentImageDataUrl: toDataUrl(await syntheticPhoto({ width: 200 })),
    };
    picture = await syntheticPhoto({ width: 512, height: 768, format: 'png' });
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
    t = await createTestApp({ garment, outfit, tryOn: editor });
  });
  beforeEach(async () => {
    jest.setSystemTime(NOW);
    editor.generate
      .mockReset()
      .mockImplementation(() => Promise.resolve(answer()));
    await resetDatabase(t.owner);
  });
  afterAll(async () => {
    await t.close();
    jest.useRealTimers();
  });

  describe('its own switch', () => {
    it('asks for a session', async () => {
      const response = await t.api().post('/api/try-ons').send(photos);

      expect(response.status).toBe(401);
      expect(response.body.code).toBe('AUTH_REQUIRED');
      expect(editor.generate).not.toHaveBeenCalled();
    });

    it('is reported with its route, and turns no other function on', async () => {
      const { token } = await person();

      const status = await t.api().get('/api/status').expect(200);

      expect(status.body.features).toEqual({
        garmentAnalysis: { enabled: false },
        outfitChoice: { enabled: false },
        tryOn: {
          enabled: true,
          route: { simulated: true, processors: [], retentionDays: 0 },
        },
      });
      const analysis = await t
        .api()
        .post('/api/garment-analysis')
        .set(bearer(token))
        .set('Idempotency-Key', key())
        .send({ imageDataUrl: toDataUrl(syntheticJpeg()) })
        .expect(503);
      expect(analysis.body.code).toBe('FEATURE_DISABLED');
      expect(garment.analyze).not.toHaveBeenCalled();
    });
  });

  describe('a picture', () => {
    it('comes back as a JPEG, with no stored permission asked, and is counted and charged once', async () => {
      const { userId, token } = await person();

      const response = await tryOn(token).expect(200);

      expect(Object.keys(response.body).sort()).toEqual([
        'imageDataUrl',
        'simulated',
      ]);
      const returned = Buffer.from(
        response.body.imageDataUrl.replace('data:image/jpeg;base64,', ''),
        'base64',
      );
      expect(await inspectPhoto(returned)).toMatchObject({
        format: 'jpeg',
        width: 512,
        height: 768,
        hasMetadata: false,
      });
      expect(await usageOf(userId)).toEqual({ used: 1, reserved: 0 });
      for (const period of [TODAY, `try-on:${TODAY}`])
        expect(await spent(period)).toEqual({ reserved: 0, actual: COST });
    });

    it('is made from photos stripped of their location before they leave', async () => {
      const marker = 'canary-gps-7c1e';
      const { token } = await person();

      await tryOn(token, key(), {
        personImageDataUrl: toDataUrl(
          await syntheticPhoto({ exifMarker: marker, orientation: 6 }),
        ),
        garmentImageDataUrl: toDataUrl(
          await syntheticPhoto({ exifMarker: marker }),
        ),
      }).expect(200);

      const [sent] = editor.generate.mock.calls[0];
      for (const photo of [sent.person, ...sent.garments]) {
        expect(Buffer.from(photo.bytes).includes(marker)).toBe(false);
        expect((await inspectPhoto(photo.bytes)).hasMetadata).toBe(false);
      }
    });
  });

  describe('a whole look', () => {
    it('goes as one picture with the person first and up to four garments', async () => {
      const { token } = await person();
      const garment = toDataUrl(await syntheticPhoto({ width: 90 }));

      await tryOn(token, key(), {
        personImageDataUrl: photos.personImageDataUrl,
        garmentImageDataUrls: [garment, garment, garment],
      }).expect(200);

      const [sent] = editor.generate.mock.calls[0];
      expect(sent.garments).toHaveLength(3);
    });

    it('refuses five garments, or both shapes at once, before anything is sent', async () => {
      const { token } = await person();
      const garment = photos.garmentImageDataUrl;

      await tryOn(token, key(), {
        personImageDataUrl: photos.personImageDataUrl,
        garmentImageDataUrls: [garment, garment, garment, garment, garment],
      }).expect(400);
      await tryOn(token, key(), {
        ...photos,
        garmentImageDataUrls: [garment],
      }).expect(400);
      expect(editor.generate).not.toHaveBeenCalled();
    });
  });

  describe('the same key', () => {
    it('never generates twice: a retry after the answer gets ALREADY_PROCESSED', async () => {
      const { userId, token } = await person();
      const idempotencyKey = key();
      await tryOn(token, idempotencyKey).expect(200);

      const retry = await tryOn(token, idempotencyKey).expect(409);

      expect(retry.body.code).toBe('ALREADY_PROCESSED');
      expect(editor.generate).toHaveBeenCalledTimes(1);
      expect(await usageOf(userId)).toEqual({ used: 1, reserved: 0 });
      expect(await spent(TODAY)).toEqual({ reserved: 0, actual: COST });
    });

    it('never generates twice: a double tap gets one picture and one REQUEST_IN_PROGRESS', async () => {
      const { token } = await person();
      const idempotencyKey = key();
      let release: () => void = () => undefined;
      const started = new Promise<void>((resolve) => {
        editor.generate.mockImplementation(
          () =>
            new Promise((finish) => {
              release = () => finish(answer());
              resolve();
            }),
        );
      });

      const first = tryOn(token, idempotencyKey).then((response) => response);
      await started;
      const second = await tryOn(token, idempotencyKey);
      release();

      expect(second.status).toBe(409);
      expect(second.body.code).toBe('REQUEST_IN_PROGRESS');
      expect((await first).status).toBe(200);
      expect(editor.generate).toHaveBeenCalledTimes(1);
    });

    it('lets one of eight simultaneous identical requests through', async () => {
      const { token } = await person();
      const idempotencyKey = key();

      const responses = await Promise.all(
        Array.from({ length: 8 }, () => tryOn(token, idempotencyKey)),
      );

      expect(responses.filter(({ status }) => status === 200)).toHaveLength(1);
      expect(responses.filter(({ status }) => status === 409)).toHaveLength(7);
      expect(editor.generate).toHaveBeenCalledTimes(1);
    });

    it('is refused with other photos', async () => {
      const { token } = await person();
      const idempotencyKey = key();
      await tryOn(token, idempotencyKey).expect(200);

      const other = await tryOn(token, idempotencyKey, {
        ...photos,
        garmentImageDataUrl: toDataUrl(await syntheticPhoto({ width: 90 })),
      }).expect(409);

      expect(other.body.code).toBe('IDEMPOTENCY_KEY_CONFLICT');
      expect(editor.generate).toHaveBeenCalledTimes(1);
    });

    it('is required', async () => {
      const { token } = await person();

      const response = await tryOn(token, null).expect(400);

      expect(response.body.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
      expect(editor.generate).not.toHaveBeenCalled();
    });
  });

  describe('when no picture is made', () => {
    it('reports the editor’s refusal as rejected and does not try the same key again', async () => {
      const { token } = await person();
      const idempotencyKey = key();
      editor.generate.mockResolvedValue({
        output: { status: 'refused' },
        usage: null,
        costMicroUsd: 0,
      });

      const response = await tryOn(token, idempotencyKey).expect(422);

      expect(response.body).toEqual({
        code: 'TRY_ON_REJECTED',
        message:
          'No se pudo generar la imagen con estas fotos. Prueba con otra foto.',
      });
      await tryOn(token, idempotencyKey).expect(409);
      expect(editor.generate).toHaveBeenCalledTimes(1);
    });

    it('releases the whole reservation when the provider fails, and the key can be tried again', async () => {
      const { userId, token } = await person();
      const idempotencyKey = key();
      editor.generate.mockRejectedValueOnce(new ProviderError(false, 503));

      const failed = await tryOn(token, idempotencyKey).expect(502);

      expect(failed.body.code).toBe('AI_UNAVAILABLE');
      expect(await usageOf(userId)).toEqual({ used: 0, reserved: 0 });
      for (const period of [TODAY, `try-on:${TODAY}`])
        expect(await spent(period)).toEqual({ reserved: 0, actual: 0 });
      await tryOn(token, idempotencyKey).expect(200);
    });

    it('reports an answer that is not a picture, and books what it cost', async () => {
      const { userId, token } = await person();
      editor.generate.mockResolvedValue({
        output: { status: 'image', bytes: Buffer.from('not a picture') },
        usage: null,
        costMicroUsd: COST,
      });

      const response = await tryOn(token).expect(502);

      expect(response.body.code).toBe('TRY_ON_RESPONSE_INVALID');
      expect(await usageOf(userId)).toEqual({ used: 0, reserved: 0 });
      expect(await spent(`try-on:${TODAY}`)).toEqual({
        reserved: 0,
        actual: COST,
      });
    });
  });

  describe('photos that are not accepted', () => {
    it.each([
      ['text', 'data:text/plain;base64,aG9sYQ==', 'IMAGE_INVALID', 400],
      [
        'bytes that only start like a JPEG',
        toDataUrl(syntheticJpeg()),
        'IMAGE_INVALID',
        400,
      ],
      [
        'a photo over 3 MiB',
        toDataUrl(
          Buffer.concat([
            syntheticJpeg(),
            Buffer.alloc(MAX_TRY_ON_IMAGE_BYTES),
          ]),
        ),
        'IMAGE_TOO_LARGE',
        413,
      ],
      [
        'a body over the limit of the route',
        toDataUrl(Buffer.alloc(6 * MAX_TRY_ON_IMAGE_BYTES)),
        'PAYLOAD_TOO_LARGE',
        413,
      ],
    ])(
      'refuses %s and sends nothing',
      async (_label, personImageDataUrl, code, status) => {
        const { userId, token } = await person();

        const response = await tryOn(token, key(), {
          ...photos,
          personImageDataUrl,
        }).expect(status);

        expect(response.body.code).toBe(code);
        expect(editor.generate).not.toHaveBeenCalled();
        expect((await usageOf(userId)) ?? { used: 0, reserved: 0 }).toEqual({
          used: 0,
          reserved: 0,
        });
        expect((await spent(TODAY))?.actual ?? 0).toBe(0);
      },
    );

    it('refuses a field the contract does not have', async () => {
      const { token } = await person();

      const response = await tryOn(token, key(), {
        ...photos,
        prompt: 'otra instrucción',
      }).expect(400);

      expect(response.body.code).toBe('VALIDATION_FAILED');
      expect(editor.generate).not.toHaveBeenCalled();
    });
  });

  describe('limits', () => {
    it('stops a person at the daily allowance, with the wait', async () => {
      const { token } = await person();
      for (let call = 0; call < 4; call += 1) await tryOn(token).expect(200);

      const response = await tryOn(token).expect(429);

      expect(response.body.code).toBe('QUOTA_EXCEEDED');
      expect(Number(response.headers['retry-after'])).toBeGreaterThan(0);
      expect(editor.generate).toHaveBeenCalledTimes(4);
    });

    it('reserves the budget before calling: of six people at once, only three fit', async () => {
      const people = await Promise.all(Array.from({ length: 6 }, person));
      let release: () => void = () => undefined;
      const held = new Promise<void>((resolve) => (release = resolve));
      editor.generate.mockImplementation(() => held.then(answer));

      const pending = people.map(({ token }) =>
        tryOn(token).then((response) => response),
      );
      // The three refusals come back while the three reservations are held.
      const refused = (await Promise.all(pending.map(settledWithin(2_000))))
        .filter((response) => response !== null)
        .map((response) => response.body.code as string);
      expect(await spent(`try-on:${TODAY}`)).toEqual({
        reserved: 3 * RESERVE,
        actual: 0,
      });
      release();
      const statuses = (await Promise.all(pending)).map(({ status }) => status);

      expect(refused).toEqual(Array(3).fill('AI_BUDGET_EXHAUSTED'));
      expect(statuses.filter((status) => status === 200)).toHaveLength(3);
      expect(statuses.filter((status) => status === 503)).toHaveLength(3);
      expect(editor.generate).toHaveBeenCalledTimes(3);
      expect(await spent(`try-on:${TODAY}`)).toEqual({
        reserved: 0,
        actual: 3 * COST,
      });
    });
  });

  describe('logs', () => {
    it('never contain a photo, the picture, the token or the account', async () => {
      const canary = 'canary-4f1d';
      const { userId, token } = await person();
      const canaryPhotos = {
        personImageDataUrl: toDataUrl(
          await syntheticPhoto({ exifMarker: canary }),
        ),
        garmentImageDataUrl: toDataUrl(
          await syntheticPhoto({ width: 180, exifMarker: canary }),
        ),
      };
      const firstLine = t.logLines.length;

      const ok = await tryOn(token, key(), canaryPhotos).expect(200);
      // The shape of an SDK error: the request rides on the error.
      editor.generate.mockRejectedValueOnce(
        Object.assign(
          new Error(`provider rejected ${canaryPhotos.personImageDataUrl}`),
          { requestBodyValues: { input_references: [canaryPhotos] } },
        ),
      );
      await tryOn(token, key(), canaryPhotos).expect(502);
      await tryOn(token, key(), {
        ...canaryPhotos,
        garmentImageDataUrl: toDataUrl(syntheticJpeg(canary)),
      }).expect(400);

      const logs = t.logLines.slice(firstLine).join('');
      expect(logs).toContain('"route":"POST /api/try-ons"');
      expect(logs).toContain('"function":"try-on"');
      expect(logs).toContain('"outcome":"ok"');
      expect(logs).toContain('"errorCode":"AI_PROVIDER_FAILED"');
      expect(logs).toContain('"errorCode":"IMAGE_INVALID"');
      const [sent] = editor.generate.mock.calls[0];
      for (const secret of [
        canary,
        canaryPhotos.personImageDataUrl.split(',')[1],
        canaryPhotos.garmentImageDataUrl.split(',')[1],
        Buffer.from(sent.person.bytes).toString('base64'),
        picture.toString('base64'),
        (ok.body.imageDataUrl as string).split(',')[1],
        token,
        userId,
      ])
        expect(logs).not.toContain(secret);
    });
  });
});

/** The response when it arrives in time, or null while it is still pending. */
function settledWithin<T>(ms: number) {
  return (pending: Promise<T>): Promise<T | null> =>
    Promise.race([
      pending,
      new Promise<null>((resolve) => setTimeout(() => resolve(null), ms)),
    ]);
}
