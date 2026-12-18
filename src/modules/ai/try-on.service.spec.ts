import type { ConfigService } from '@nestjs/config';
import type { TryOnRequest } from './contracts/try-on.contract';
import { mock } from 'jest-mock-extended';
import type { AppConfig, TryOnConfig } from '../../config/configuration';
import { AppException } from '../../shared/errors/app.exception';
import { SafeLogger } from '../../shared/logging/safe-logger';
import {
  syntheticJpeg,
  toDataUrl,
} from '../../shared/testing/synthetic-images';
import {
  inspectPhoto,
  syntheticPhoto,
} from '../../shared/testing/synthetic-photos';
import { IdempotencyService } from '../usage/idempotency.service';
import { UsageService, type Reservation } from '../usage/usage.service';
import { MAX_TRY_ON_IMAGE_BYTES } from './contracts/try-on.contract';
import { ImageSanitizer } from './image-sanitizer';
import { ProviderError, type TryOnProvider } from './providers/ai-provider';
import { TryOnService } from './try-on.service';

const user = {
  id: '6f0c2f4e-8a55-4c1b-9d3e-2b7a1c9e4f10',
  authenticatedAt: null,
};
const key = 'tryon-Ab3dEf6hIj9kLm2n';
const now = new Date('2026-12-06T12:00:00Z');
const RESERVE = 300_000;
const COST = 41_000;

function settings(overrides: Partial<TryOnConfig> = {}): TryOnConfig {
  return {
    enabled: true,
    provider: 'openrouter',
    model: 'example/image-editor',
    route: {
      simulated: false,
      processors: ['OpenRouter', 'Example'],
      retentionDays: 30,
    },
    timeoutMs: 50,
    ...overrides,
  } as TryOnConfig;
}

describe('TryOnService', () => {
  const provider = mock<TryOnProvider>({ id: 'openrouter' });
  const usage = mock<UsageService>();
  const idempotency = mock<IdempotencyService>();
  const config = mock<ConfigService<AppConfig, true>>();
  const logger = mock<SafeLogger>();
  // The real sanitizer: what the provider receives is the point of the tests.
  const service = new TryOnService(
    provider,
    new ImageSanitizer(),
    usage,
    idempotency,
    config,
    logger,
  );
  const reservation = { reservedMicroUsd: RESERVE } as Reservation;
  let body: { personImageDataUrl: string; garmentImageDataUrl: string };

  let picture: Buffer;

  const generate = (sent: TryOnRequest = body) =>
    service.generate(user, key, sent, now);
  const configure = (overrides?: Partial<TryOnConfig>) =>
    config.get.mockReturnValue({ tryOn: settings(overrides) });

  beforeAll(async () => {
    body = {
      personImageDataUrl: toDataUrl(await syntheticPhoto()),
      garmentImageDataUrl: toDataUrl(
        await syntheticPhoto({ format: 'png' }),
        'image/png',
      ),
    };
    picture = await syntheticPhoto({ width: 512, height: 768, format: 'png' });
  });

  beforeEach(() => {
    jest.resetAllMocks();
    configure();
    idempotency.begin.mockResolvedValue({ key, claim: { status: 'acquired' } });
    usage.reserve.mockResolvedValue(reservation);
    provider.generate.mockResolvedValue({
      output: { status: 'image', bytes: picture },
      usage: { inputTokens: 600, outputTokens: 1_300 },
      costMicroUsd: COST,
    });
  });

  describe('before anything is sent', () => {
    it('refuses while its switch is off, without touching a photo, a key or a quota', async () => {
      configure({ enabled: false });

      await expect(generate()).rejects.toMatchObject({
        code: 'FEATURE_DISABLED',
        status: 503,
      });
      expect(idempotency.begin).not.toHaveBeenCalled();
      expect(usage.reserve).not.toHaveBeenCalled();
      expect(provider.generate).not.toHaveBeenCalled();
    });

    it.each(['personImageDataUrl', 'garmentImageDataUrl'] as const)(
      'refuses a %s that is not an image before taking the key or a quota',
      async (field) => {
        await expect(
          generate({ ...body, [field]: 'data:text/plain;base64,aG9sYQ==' }),
        ).rejects.toMatchObject({ code: 'IMAGE_INVALID', status: 400 });
        expect(idempotency.begin).not.toHaveBeenCalled();
        expect(usage.reserve).not.toHaveBeenCalled();
        expect(provider.generate).not.toHaveBeenCalled();
      },
    );

    it('refuses a photo over the size limit', async () => {
      const oversized = Buffer.concat([
        syntheticJpeg(),
        Buffer.alloc(MAX_TRY_ON_IMAGE_BYTES),
      ]);

      await expect(
        generate({ ...body, personImageDataUrl: toDataUrl(oversized) }),
      ).rejects.toMatchObject({ code: 'IMAGE_TOO_LARGE', status: 413 });
      expect(provider.generate).not.toHaveBeenCalled();
    });

    it('sends a whole look as the person and every garment, in order', async () => {
      const look = {
        personImageDataUrl: body.personImageDataUrl,
        garmentImageDataUrls: [
          body.garmentImageDataUrl,
          toDataUrl(await syntheticPhoto({ width: 80, height: 120 })),
          toDataUrl(await syntheticPhoto({ width: 60, height: 60 })),
        ],
      };

      await generate(look);

      const [sent] = provider.generate.mock.calls[0];
      expect(sent.garments).toHaveLength(3);
      expect(idempotency.begin).toHaveBeenCalledWith(
        user.id,
        key,
        'try-on',
        look,
        expect.any(Number),
      );
    });

    it('refuses a photo that cannot be decoded, gives the quota back and leaves the key free', async () => {
      await expect(
        generate({ ...body, garmentImageDataUrl: toDataUrl(syntheticJpeg()) }),
      ).rejects.toMatchObject({ code: 'IMAGE_INVALID', status: 400 });

      expect(provider.generate).not.toHaveBeenCalled();
      expect(usage.settle).toHaveBeenCalledWith(reservation, {
        counted: false,
        actualMicroUsd: 0,
      });
      expect(idempotency.fail).toHaveBeenCalledWith(user.id, key);
      expect(idempotency.complete).not.toHaveBeenCalled();
    });

    it('does not call the provider when the key was already used', async () => {
      idempotency.begin.mockRejectedValue(
        new AppException(409, 'ALREADY_PROCESSED'),
      );

      await expect(generate()).rejects.toMatchObject({
        code: 'ALREADY_PROCESSED',
      });
      expect(usage.reserve).not.toHaveBeenCalled();
      expect(provider.generate).not.toHaveBeenCalled();
    });

    it('holds the key for as long as the provider may take, plus a margin', async () => {
      configure({ timeoutMs: 120_000 });

      await generate();

      expect(idempotency.begin).toHaveBeenCalledWith(
        user.id,
        key,
        'try-on',
        body,
        180,
      );
    });

    it('frees the key and sends nothing when the quota or the budget refuses', async () => {
      usage.reserve.mockRejectedValue(
        new AppException(429, 'QUOTA_EXCEEDED', 3_600),
      );

      await expect(generate()).rejects.toMatchObject({
        code: 'QUOTA_EXCEEDED',
      });
      expect(idempotency.fail).toHaveBeenCalledWith(user.id, key);
      expect(provider.generate).not.toHaveBeenCalled();
    });
  });

  describe('what the provider receives', () => {
    it('gets both photos without location or any other metadata, reduced and as JPEG', async () => {
      const marker = 'canary-gps-7c1e';
      const person = await syntheticPhoto({
        width: 2_400,
        height: 1_800,
        exifMarker: marker,
        orientation: 6,
      });
      const garment = await syntheticPhoto({
        exifMarker: marker,
        format: 'webp',
      });
      expect(person.includes(marker)).toBe(true);

      await generate({
        personImageDataUrl: toDataUrl(person),
        garmentImageDataUrl: toDataUrl(garment, 'image/webp'),
      });

      const [sent] = provider.generate.mock.calls[0];
      for (const photo of [sent.person, ...sent.garments]) {
        expect(photo.mediaType).toBe('image/jpeg');
        expect(Buffer.from(photo.bytes).includes(marker)).toBe(false);
        expect(await inspectPhoto(photo.bytes)).toMatchObject({
          format: 'jpeg',
          hasMetadata: false,
        });
      }
      // Upright, as the person saw it, and no larger than 1536 px.
      expect(await inspectPhoto(sent.person.bytes)).toMatchObject({
        width: 1_152,
        height: 1_536,
      });
    });
  });

  describe('a generated picture', () => {
    it('is returned as a clean JPEG, never as the bytes the provider sent', async () => {
      const marker = 'canary-out-91aa';
      provider.generate.mockResolvedValue({
        output: {
          status: 'image',
          bytes: await syntheticPhoto({ format: 'png', exifMarker: marker }),
        },
        usage: null,
        costMicroUsd: COST,
      });

      const response = await generate();

      expect(response.simulated).toBe(false);
      expect(response.imageDataUrl).toMatch(/^data:image\/jpeg;base64,/);
      const returned = Buffer.from(
        response.imageDataUrl.split(',')[1],
        'base64',
      );
      expect(returned.includes(marker)).toBe(false);
      expect(await inspectPhoto(returned)).toMatchObject({
        format: 'jpeg',
        hasMetadata: false,
      });
    });

    it('counts against the allowance, books the reported cost and keeps nothing for a retry', async () => {
      await generate();

      expect(usage.settle).toHaveBeenCalledWith(reservation, {
        counted: true,
        actualMicroUsd: COST,
      });
      expect(idempotency.complete).toHaveBeenCalledWith(user.id, key, null);
    });

    it('books the whole reserve when the provider reports no cost', async () => {
      provider.generate.mockResolvedValue({
        output: { status: 'image', bytes: picture },
        usage: null,
        costMicroUsd: null,
      });

      await generate();

      expect(usage.settle).toHaveBeenCalledWith(reservation, {
        counted: true,
        actualMicroUsd: RESERVE,
      });
    });

    it('says so when it is the simulation’s copy of the person’s photo', async () => {
      configure({
        provider: 'simulated',
        model: null,
        route: { simulated: true, processors: [], retentionDays: 0 },
      });

      await expect(generate()).resolves.toMatchObject({ simulated: true });
    });

    it('is still delivered when the bookkeeping fails afterwards', async () => {
      usage.settle.mockRejectedValue(new Error('ECONNRESET'));
      idempotency.complete.mockRejectedValue(new Error('ECONNRESET'));

      await expect(generate()).resolves.toMatchObject({ simulated: false });
      expect(logger.error).toHaveBeenCalledWith(
        'USAGE_SETTLE_FAILED',
        expect.any(Error),
      );
    });
  });

  describe('when no picture comes back', () => {
    it('reports a refusal of the photos as rejected, and spends the key', async () => {
      provider.generate.mockResolvedValue({
        output: { status: 'refused' },
        usage: null,
        costMicroUsd: 0,
      });

      await expect(generate()).rejects.toMatchObject({
        code: 'TRY_ON_REJECTED',
        status: 422,
      });
      expect(usage.settle).toHaveBeenCalledWith(reservation, {
        counted: true,
        actualMicroUsd: 0,
      });
      expect(idempotency.complete).toHaveBeenCalledWith(user.id, key, null);
    });

    it('gives up after the configured wait, cancels the call and books the reserve', async () => {
      let signal: AbortSignal | undefined;
      provider.generate.mockImplementation((_photos, received) => {
        signal = received;
        return new Promise(() => undefined);
      });

      await expect(generate()).rejects.toMatchObject({
        code: 'AI_TIMEOUT',
        status: 504,
      });
      expect(signal?.aborted).toBe(true);
      expect(usage.settle).toHaveBeenCalledWith(reservation, {
        counted: false,
        actualMicroUsd: RESERVE,
      });
      // It may have been billed: the same key must not pay for another one.
      expect(idempotency.complete).toHaveBeenCalledWith(user.id, key, null);
      expect(idempotency.fail).not.toHaveBeenCalled();
    });

    it('releases everything when the provider refused the call without charging', async () => {
      provider.generate.mockRejectedValue(new ProviderError(false, 503));

      await expect(generate()).rejects.toMatchObject({
        code: 'AI_UNAVAILABLE',
        status: 502,
      });
      expect(usage.settle).toHaveBeenCalledWith(reservation, {
        counted: false,
        actualMicroUsd: 0,
      });
      expect(idempotency.fail).toHaveBeenCalledWith(user.id, key);
      expect(idempotency.complete).not.toHaveBeenCalled();
    });

    it('books the reserve and spends the key when the call may have been billed', async () => {
      provider.generate.mockRejectedValue(new ProviderError(true));

      await expect(generate()).rejects.toMatchObject({
        code: 'AI_UNAVAILABLE',
      });
      expect(usage.settle).toHaveBeenCalledWith(reservation, {
        counted: false,
        actualMicroUsd: RESERVE,
      });
      expect(idempotency.complete).toHaveBeenCalledWith(user.id, key, null);
    });

    it.each([
      ['nothing', null],
      ['text instead of a picture', { status: 'image', text: 'no puedo' }],
      [
        'bytes that are not a picture',
        { status: 'image', bytes: syntheticJpeg() },
      ],
      ['a field outside the contract', { status: 'refused', reason: 'x' }],
    ])(
      'reports %s as an unusable answer without counting it',
      async (_label, output) => {
        provider.generate.mockResolvedValue({
          output,
          usage: null,
          costMicroUsd: COST,
        });

        await expect(generate()).rejects.toMatchObject({
          code: 'TRY_ON_RESPONSE_INVALID',
          status: 502,
        });
        expect(usage.settle).toHaveBeenCalledWith(reservation, {
          counted: false,
          actualMicroUsd: COST,
        });
      },
    );

    it('logs a defect of the adapter by its class, never by its content', async () => {
      const defect = new TypeError(`cannot send ${body.personImageDataUrl}`);
      provider.generate.mockRejectedValue(defect);

      await expect(generate()).rejects.toMatchObject({
        code: 'AI_UNAVAILABLE',
      });
      expect(logger.error).toHaveBeenCalledWith('AI_PROVIDER_FAILED', defect);
    });
  });

  describe('the log of a call', () => {
    it('has the route and the outcome, and nothing about the photos or the person', async () => {
      await generate();

      expect(logger.aiCall).toHaveBeenCalledTimes(1);
      expect(logger.aiCall).toHaveBeenCalledWith({
        function: 'try-on',
        provider: 'openrouter',
        model: 'example/image-editor',
        outcome: 'ok',
        durationMs: expect.any(Number),
        inputTokens: 600,
        outputTokens: 1_300,
      });
    });

    it.each([
      [
        'declined',
        { output: { status: 'refused' }, usage: null, costMicroUsd: 0 },
      ],
      ['invalid_output', { output: null, usage: null, costMicroUsd: 0 }],
    ] as const)('records %s', async (outcome, result) => {
      provider.generate.mockResolvedValue(result);

      await expect(generate()).rejects.toBeInstanceOf(AppException);
      expect(logger.aiCall).toHaveBeenCalledWith(
        expect.objectContaining({ outcome }),
      );
    });

    it('records the status the provider refused with', async () => {
      provider.generate.mockRejectedValue(new ProviderError(false, 429));

      await expect(generate()).rejects.toBeInstanceOf(AppException);
      expect(logger.aiCall).toHaveBeenCalledWith(
        expect.objectContaining({ outcome: 'failed', providerStatus: 429 }),
      );
    });
  });
});
