import type { ConfigService } from '@nestjs/config';
import { mock } from 'jest-mock-extended';
import type { AiConfig, AppConfig } from '../../config/configuration';
import { AppException } from '../../shared/errors/app.exception';
import { SafeLogger } from '../../shared/logging/safe-logger';
import {
  syntheticJpeg,
  toDataUrl,
} from '../../shared/testing/synthetic-images';
import { ConsentsService } from '../consents/consents.service';
import { IdempotencyService } from '../usage/idempotency.service';
import { UsageService, type Reservation } from '../usage/usage.service';
import { AiService } from './ai.service';
import {
  ProviderError,
  type GarmentAnalysisProvider,
  type OutfitChoiceProvider,
} from './providers/ai-provider';

const user = {
  id: '6f0c2f4e-8a55-4c1b-9d3e-2b7a1c9e4f10',
  authenticatedAt: null,
};
const key = '0f8fad5b-d9cb-469f-a165-70867728950e';
const now = new Date('2026-11-11T12:00:00Z');
const photo = { imageDataUrl: toDataUrl(syntheticJpeg()) };
const piece = {
  category: 'top' as const,
  colors: [],
  styles: [],
  warmth: 1,
  rainReady: false,
  fitsOccasion: true,
  wornRecently: false,
  wearMore: false,
};
const outfits = {
  occasion: 'casual' as const,
  temperatureC: 18,
  raining: false,
  preferredColors: [],
  preferredStyles: [],
  candidates: [
    [piece, piece],
    [piece, piece],
  ],
};
const suggestion = { name: 'Camisa', category: 'top', colors: ['azul'] };

function aiConfig(enabled = true): AiConfig {
  const fn = (model: string, reserveMicroUsd: number) => ({
    enabled,
    model,
    reserveMicroUsd,
  });
  return {
    providerTimeoutMs: 50,
    functions: {
      'garment-analysis': fn('openai/gpt-6-luna', 2_000),
      'outfit-choice': fn('anthropic/claude-sonnet-5.5', 17_000),
    },
  } as unknown as AiConfig;
}

describe('AiService', () => {
  const garmentProvider = mock<GarmentAnalysisProvider>({ id: 'openai' });
  const outfitProvider = mock<OutfitChoiceProvider>({ id: 'anthropic' });
  const consents = mock<ConsentsService>();
  const usage = mock<UsageService>();
  const idempotency = mock<IdempotencyService>();
  const config = mock<ConfigService<AppConfig, true>>();
  const logger = mock<SafeLogger>();
  const service = new AiService(
    garmentProvider,
    outfitProvider,
    consents,
    usage,
    idempotency,
    config,
    logger,
  );
  const reservation = { reservedMicroUsd: 17_000 } as Reservation;

  const analyze = () => service.analyzeGarment(user, key, photo, now);
  const choose = () => service.chooseOutfit(user, key, outfits, now);

  beforeEach(() => {
    jest.resetAllMocks();
    config.get.mockReturnValue(aiConfig());
    idempotency.begin.mockResolvedValue({
      key,
      claim: { status: 'acquired' },
    });
    usage.reserve.mockResolvedValue(reservation);
    garmentProvider.analyze.mockResolvedValue({
      output: { status: 'ok', suggestion },
      usage: { inputTokens: 1_000, outputTokens: 40 },
      costMicroUsd: 120,
    });
    outfitProvider.choose.mockResolvedValue({
      output: { index: 1 },
      usage: { inputTokens: 1_450, outputTokens: 200 },
      costMicroUsd: 4_900,
    });
  });

  describe('before the provider is reached', () => {
    it('refuses a function that is switched off without checking anything else', async () => {
      config.get.mockReturnValue(aiConfig(false));

      await expect(analyze()).rejects.toMatchObject({
        code: 'FEATURE_DISABLED',
        status: 503,
      });
      expect(consents.assertGranted).not.toHaveBeenCalled();
      expect(garmentProvider.analyze).not.toHaveBeenCalled();
    });

    it('rejects an invalid photo before any quota is reserved', async () => {
      await expect(
        service.analyzeGarment(user, key, { imageDataUrl: 'nope' }, now),
      ).rejects.toMatchObject({ code: 'IMAGE_INVALID' });
      expect(usage.reserve).not.toHaveBeenCalled();
    });

    it('sends nothing without the person’s permission', async () => {
      consents.assertGranted.mockRejectedValue(
        new AppException(403, 'CONSENT_REQUIRED'),
      );

      await expect(analyze()).rejects.toMatchObject({
        code: 'CONSENT_REQUIRED',
      });
      expect(idempotency.begin).not.toHaveBeenCalled();
      expect(usage.reserve).not.toHaveBeenCalled();
      expect(garmentProvider.analyze).not.toHaveBeenCalled();
    });

    it('answers a retry from the record, without reserving or calling again', async () => {
      idempotency.begin.mockResolvedValue({
        key,
        claim: { status: 'replay', response: { index: 1 } },
      });

      await expect(choose()).resolves.toEqual({ index: 1 });
      expect(usage.reserve).not.toHaveBeenCalled();
      expect(outfitProvider.choose).not.toHaveBeenCalled();
    });

    it('frees the key when the quota refuses, so the same request can be retried', async () => {
      usage.reserve.mockRejectedValue(
        new AppException(429, 'QUOTA_EXCEEDED', 60),
      );

      await expect(choose()).rejects.toMatchObject({ code: 'QUOTA_EXCEEDED' });
      expect(idempotency.fail).toHaveBeenCalledWith(user.id, key);
      expect(outfitProvider.choose).not.toHaveBeenCalled();
      expect(usage.settle).not.toHaveBeenCalled();
    });

    it('reserves before calling the provider', async () => {
      const order: string[] = [];
      usage.reserve.mockImplementation(() => {
        order.push('reserve');
        return Promise.resolve(reservation);
      });
      outfitProvider.choose.mockImplementation(() => {
        order.push('provider');
        return Promise.resolve({
          output: { index: 0 },
          usage: null,
          costMicroUsd: null,
        });
      });

      await choose();

      expect(order).toEqual(['reserve', 'provider']);
    });
  });

  describe('when the provider answers', () => {
    it('returns only the proposal for the garment', async () => {
      await expect(analyze()).resolves.toEqual({ suggestion });
    });

    it('books the cost the provider reported', async () => {
      await choose();

      expect(usage.settle).toHaveBeenCalledWith(reservation, {
        counted: true,
        actualMicroUsd: 4_900,
      });
    });

    it('books the estimate when the provider does not report the cost', async () => {
      outfitProvider.choose.mockResolvedValue({
        output: { index: 0 },
        usage: null,
        costMicroUsd: null,
      });

      await choose();

      expect(usage.settle).toHaveBeenCalledWith(reservation, {
        counted: true,
        actualMicroUsd: 17_000,
      });
    });

    it('keeps the chosen index so a retry gets the same answer', async () => {
      await choose();

      expect(idempotency.complete).toHaveBeenCalledWith(user.id, key, {
        index: 1,
      });
    });

    it('never keeps what was read from a photo', async () => {
      await analyze();

      expect(idempotency.complete).toHaveBeenCalledWith(user.id, key, null);
    });

    it.each([
      ['multiple_garments', 'GARMENT_MULTIPLE'],
      ['unclear', 'GARMENT_UNCLEAR'],
      ['not_garment', 'GARMENT_NOT_FOUND'],
    ])(
      'explains a photo judged %s and still counts the call',
      async (status, code) => {
        garmentProvider.analyze.mockResolvedValue({
          output: { status, suggestion: null },
          usage: { inputTokens: 1_000, outputTokens: 10 },
          costMicroUsd: 105,
        });

        await expect(analyze()).rejects.toMatchObject({ code, status: 422 });
        expect(usage.settle).toHaveBeenCalledWith(
          reservation,
          expect.objectContaining({ counted: true }),
        );
        expect(idempotency.complete).toHaveBeenCalledWith(user.id, key, null);
      },
    );

    it('logs the provider, the outcome and the tokens, and nothing else', async () => {
      await analyze();

      expect(logger.aiCall).toHaveBeenCalledWith({
        function: 'garment-analysis',
        provider: 'openai',
        model: 'openai/gpt-6-luna',
        outcome: 'ok',
        durationMs: expect.any(Number) as number,
        inputTokens: 1_000,
        outputTokens: 40,
      });
    });

    it('still answers when the bookkeeping fails afterwards', async () => {
      usage.settle.mockRejectedValue(new Error('connection lost'));
      idempotency.complete.mockRejectedValue(new Error('connection lost'));

      await expect(choose()).resolves.toEqual({ index: 1 });
      expect(logger.error).toHaveBeenCalledWith(
        'USAGE_SETTLE_FAILED',
        expect.any(Error),
      );
    });
  });

  describe('when the provider cannot be trusted or reached', () => {
    it.each([
      ['an index outside the candidates', { index: 2 }],
      ['an extra field', { index: 0, reason: 'matches your style' }],
      ['free text', 'I would wear the first one'],
    ])('rejects %s as an answer', async (_case, output) => {
      outfitProvider.choose.mockResolvedValue({
        output,
        usage: { inputTokens: 100, outputTokens: 10 },
        costMicroUsd: 300,
      });

      await expect(choose()).rejects.toMatchObject({
        code: 'AI_UNAVAILABLE',
        status: 502,
      });
    });

    it('rejects a garment proposal with attributes nobody asked for', async () => {
      garmentProvider.analyze.mockResolvedValue({
        output: { status: 'ok', suggestion: { ...suggestion, size: 'M' } },
        usage: { inputTokens: 100, outputTokens: 10 },
        costMicroUsd: 15,
      });

      await expect(analyze()).rejects.toMatchObject({ code: 'AI_UNAVAILABLE' });
    });

    it('books the spend of an unusable answer but gives the quota back', async () => {
      outfitProvider.choose.mockResolvedValue({
        output: { index: 9 },
        usage: { inputTokens: 100, outputTokens: 10 },
        costMicroUsd: 300,
      });

      await expect(choose()).rejects.toBeInstanceOf(AppException);

      expect(usage.settle).toHaveBeenCalledWith(reservation, {
        counted: false,
        actualMicroUsd: 300,
      });
      expect(idempotency.fail).toHaveBeenCalledWith(user.id, key);
    });

    it('charges nothing for an error the adapter did not classify, and logs its class', async () => {
      const providerError = Object.assign(new Error('401 from provider'), {
        requestBodyValues: { image: photo.imageDataUrl },
      });
      outfitProvider.choose.mockRejectedValue(providerError);

      await expect(choose()).rejects.toMatchObject({
        code: 'AI_UNAVAILABLE',
        status: 502,
      });
      expect(usage.settle).toHaveBeenCalledWith(reservation, {
        counted: false,
        actualMicroUsd: 0,
      });
      expect(idempotency.fail).toHaveBeenCalledWith(user.id, key);
      expect(logger.error).toHaveBeenCalledWith(
        'AI_PROVIDER_FAILED',
        providerError,
      );
    });

    it('books nothing when the provider answers with an error status, and logs the status', async () => {
      outfitProvider.choose.mockRejectedValue(new ProviderError(false, 429));

      await expect(choose()).rejects.toMatchObject({ code: 'AI_UNAVAILABLE' });

      expect(usage.settle).toHaveBeenCalledWith(reservation, {
        counted: false,
        actualMicroUsd: 0,
      });
      expect(logger.aiCall).toHaveBeenCalledWith(
        expect.objectContaining({ outcome: 'failed', providerStatus: 429 }),
      );
      expect(logger.error).not.toHaveBeenCalled();
    });

    it('assumes the estimate was charged when the connection drops mid-call', async () => {
      outfitProvider.choose.mockRejectedValue(new ProviderError(true));

      await expect(choose()).rejects.toMatchObject({ code: 'AI_UNAVAILABLE' });

      expect(usage.settle).toHaveBeenCalledWith(reservation, {
        counted: false,
        actualMicroUsd: 17_000,
      });
    });

    it('aborts a slow provider and assumes it charged the estimate', async () => {
      let aborted = false;
      outfitProvider.choose.mockImplementation(
        (_input, signal) =>
          new Promise((_resolve, reject) =>
            signal.addEventListener('abort', () => {
              aborted = true;
              reject(new Error('aborted'));
            }),
          ),
      );

      await expect(choose()).rejects.toMatchObject({
        code: 'AI_TIMEOUT',
        status: 504,
      });
      expect(aborted).toBe(true);
      expect(usage.settle).toHaveBeenCalledWith(reservation, {
        counted: false,
        actualMicroUsd: 17_000,
      });
    });

    it.each([Number.NaN, -3, Number.POSITIVE_INFINITY])(
      'books the estimate when the reported cost is %p',
      async (costMicroUsd) => {
        outfitProvider.choose.mockResolvedValue({
          output: { index: 0 },
          usage: { inputTokens: 1_450, outputTokens: 200 },
          costMicroUsd,
        });

        await choose();

        expect(usage.settle).toHaveBeenCalledWith(reservation, {
          counted: true,
          actualMicroUsd: 17_000,
        });
      },
    );

    it('rounds a fractional cost up', async () => {
      outfitProvider.choose.mockResolvedValue({
        output: { index: 0 },
        usage: null,
        costMicroUsd: 4_899.2,
      });

      await choose();

      expect(usage.settle).toHaveBeenCalledWith(reservation, {
        counted: true,
        actualMicroUsd: 4_900,
      });
    });
  });
});
