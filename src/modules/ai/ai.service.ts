import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Prisma } from '@prisma/client';
import type { AiConfig, AppConfig } from '../../config/configuration';
import type { AiFunction } from '../../shared/ai/ai-function';
import type { AuthenticatedUser } from '../../shared/auth/authenticated-user';
import {
  AppException,
  type ErrorCode,
} from '../../shared/errors/app.exception';
import {
  SafeLogger,
  type AiCallLogEntry,
} from '../../shared/logging/safe-logger';
import { ConsentsService } from '../consents/consents.service';
import { IdempotencyService } from '../usage/idempotency.service';
import { UsageService, type Reservation } from '../usage/usage.service';
import {
  garmentAnalysisOutput,
  parseImageDataUrl,
  type DeclinedStatus,
  type GarmentAnalysisRequest,
  type GarmentAnalysisResponse,
} from './contracts/garment-analysis.contract';
import {
  outfitChoiceOutput,
  type OutfitChoiceRequest,
  type OutfitChoiceResponse,
} from './contracts/outfit-choice.contract';
import {
  GARMENT_ANALYSIS_PROVIDER,
  OUTFIT_CHOICE_PROVIDER,
  type GarmentAnalysisProvider,
  ProviderError,
  type OutfitChoiceProvider,
  type ProviderResult,
  type TokenUsage,
} from './providers/ai-provider';

/** What the provider's answer means for the person who asked. */
type Interpretation<T> = { response: T } | { declined: AppException };

interface AiJob<T> {
  fn: AiFunction;
  providerId: string;
  user: AuthenticatedUser;
  idempotencyKey: unknown;
  body: unknown;
  now: Date;
  /** Only an answer with nothing derived from a photo is kept for a retry. */
  keepResponse: boolean;
  call(signal: AbortSignal): Promise<ProviderResult>;
  /** Throws when the provider's output is not what the contract allows. */
  interpret(output: unknown): Interpretation<T>;
}

type Attempt<T> = { actualMicroUsd: number } & (
  | { kind: 'answered'; response: T }
  | { kind: 'declined'; declined: AppException }
  | { kind: 'failed'; error: AppException }
);

class ProviderTimeout extends Error {}

type AttemptLog = (
  outcome: AiCallLogEntry['outcome'],
  details?: Partial<TokenUsage> & { providerStatus?: number },
) => void;

const DECLINED_CODES: Record<DeclinedStatus, ErrorCode> = {
  multiple_garments: 'GARMENT_MULTIPLE',
  unclear: 'GARMENT_UNCLEAR',
  not_garment: 'GARMENT_NOT_FOUND',
};

@Injectable()
export class AiService {
  constructor(
    @Inject(GARMENT_ANALYSIS_PROVIDER)
    private readonly garmentProvider: GarmentAnalysisProvider,
    @Inject(OUTFIT_CHOICE_PROVIDER)
    private readonly outfitProvider: OutfitChoiceProvider,
    private readonly consents: ConsentsService,
    private readonly usage: UsageService,
    private readonly idempotency: IdempotencyService,
    private readonly config: ConfigService<AppConfig, true>,
    private readonly logger: SafeLogger,
  ) {}

  /**
   * Proposes name, category and colors for one garment. The photo passes
   * through memory only, and the answer is never saved: the person confirms
   * it in the app.
   */
  async analyzeGarment(
    user: AuthenticatedUser,
    idempotencyKey: unknown,
    body: GarmentAnalysisRequest,
    now: Date,
  ): Promise<GarmentAnalysisResponse> {
    this.assertEnabled('garment-analysis');
    const image = parseImageDataUrl(body.imageDataUrl);
    return this.run<GarmentAnalysisResponse>({
      fn: 'garment-analysis',
      providerId: this.garmentProvider.id,
      user,
      idempotencyKey,
      body,
      now,
      keepResponse: false,
      call: (signal) => this.garmentProvider.analyze(image, signal),
      interpret: (output) => {
        const result = garmentAnalysisOutput.parse(output);
        return result.status === 'ok'
          ? { response: { suggestion: result.suggestion } }
          : {
              declined: new AppException(
                HttpStatus.UNPROCESSABLE_ENTITY,
                DECLINED_CODES[result.status],
              ),
            };
      },
    });
  }

  /** Picks one of the outfits the phone already found valid. */
  async chooseOutfit(
    user: AuthenticatedUser,
    idempotencyKey: unknown,
    body: OutfitChoiceRequest,
    now: Date,
  ): Promise<OutfitChoiceResponse> {
    this.assertEnabled('outfit-choice');
    return this.run<OutfitChoiceResponse>({
      fn: 'outfit-choice',
      providerId: this.outfitProvider.id,
      user,
      idempotencyKey,
      body,
      now,
      keepResponse: true,
      call: (signal) => this.outfitProvider.choose(body, signal),
      interpret: (output) => {
        const choice = outfitChoiceOutput.parse(output);
        if (choice.index >= body.candidates.length)
          throw new Error('Choice outside the candidates');
        return { response: choice };
      },
    });
  }

  /**
   * Permission, then the idempotency key, then the reservation: the provider
   * is reached only when all three hold. Whatever happens afterwards, the
   * reservation is settled once and the key records the outcome.
   */
  private async run<T extends Prisma.InputJsonValue>(
    job: AiJob<T>,
  ): Promise<T> {
    const userId = job.user.id;
    await this.consents.assertGranted(userId, job.fn);
    const { key, claim } = await this.idempotency.begin(
      userId,
      job.idempotencyKey,
      job.fn,
      job.body,
    );
    if (claim.status === 'replay') return claim.response as T;

    let reservation: Reservation;
    try {
      reservation = await this.usage.reserve(userId, job.fn, job.now);
    } catch (error) {
      await this.idempotency.fail(userId, key);
      throw error;
    }

    const attempt = await this.attempt(job, reservation);
    await this.quietly('USAGE_SETTLE_FAILED', () =>
      this.usage.settle(reservation, {
        counted: attempt.kind !== 'failed',
        actualMicroUsd: attempt.actualMicroUsd,
      }),
    );
    if (attempt.kind === 'failed') {
      await this.quietly('IDEMPOTENCY_RECORD_FAILED', () =>
        this.idempotency.fail(userId, key),
      );
      throw attempt.error;
    }
    const kept =
      job.keepResponse && attempt.kind === 'answered' ? attempt.response : null;
    await this.quietly('IDEMPOTENCY_RECORD_FAILED', () =>
      this.idempotency.complete(userId, key, kept),
    );
    if (attempt.kind === 'declined') throw attempt.declined;
    return attempt.response;
  }

  private async attempt<T>(
    job: AiJob<T>,
    reservation: Reservation,
  ): Promise<Attempt<T>> {
    const startedAt = Date.now();
    const log: AttemptLog = (outcome, details) =>
      this.logger.aiCall({
        function: job.fn,
        provider: job.providerId,
        outcome,
        durationMs: Date.now() - startedAt,
        ...details,
      });

    let result: ProviderResult;
    try {
      result = await this.callWithTimeout((signal) => job.call(signal));
    } catch (error) {
      return this.failedAttempt(error, reservation, log);
    }

    const usage = validUsage(result.usage);
    const actualMicroUsd = this.costOf(job.fn, usage, reservation);
    let interpretation: Interpretation<T>;
    try {
      interpretation = job.interpret(result.output);
    } catch {
      log('invalid_output', usage ?? undefined);
      return { kind: 'failed', error: unavailable(), actualMicroUsd };
    }
    if ('declined' in interpretation) {
      log('declined', usage ?? undefined);
      return {
        kind: 'declined',
        declined: interpretation.declined,
        actualMicroUsd,
      };
    }
    log('ok', usage ?? undefined);
    return {
      kind: 'answered',
      response: interpretation.response,
      actualMicroUsd,
    };
  }

  /**
   * No answer arrived. A refusal by the provider costs nothing; a timeout or a
   * dropped connection may have been billed, so the estimate is booked.
   */
  private failedAttempt(
    error: unknown,
    reservation: Reservation,
    log: AttemptLog,
  ): Attempt<never> {
    if (error instanceof ProviderTimeout) {
      log('timeout');
      return {
        kind: 'failed',
        error: new AppException(HttpStatus.GATEWAY_TIMEOUT, 'AI_TIMEOUT'),
        actualMicroUsd: reservation.reservedMicroUsd,
      };
    }
    const providerError = error instanceof ProviderError ? error : null;
    log('failed', { providerStatus: providerError?.status });
    // Anything else is a defect in an adapter: logged by class, never by content.
    if (!providerError) this.logger.error('AI_PROVIDER_FAILED', error);
    return {
      kind: 'failed',
      error: unavailable(),
      actualMicroUsd: providerError?.mayHaveBilled
        ? reservation.reservedMicroUsd
        : 0,
    };
  }

  private async callWithTimeout(
    call: (signal: AbortSignal) => Promise<ProviderResult>,
  ): Promise<ProviderResult> {
    const controller = new AbortController();
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new ProviderTimeout());
      }, this.ai().providerTimeoutMs);
    });
    const pending = Promise.resolve().then(() => call(controller.signal));
    // A provider that rejects after the timeout must not crash the process.
    pending.catch(() => undefined);
    try {
      return await Promise.race([pending, timeout]);
    } finally {
      clearTimeout(timer);
    }
  }

  private costOf(
    fn: AiFunction,
    usage: TokenUsage | null,
    reservation: Reservation,
  ): number {
    if (!usage) return reservation.reservedMicroUsd;
    const prices = this.ai().functions[fn];
    return Math.ceil(
      usage.inputTokens * prices.inputMicroUsdPerToken +
        usage.outputTokens * prices.outputMicroUsdPerToken,
    );
  }

  private assertEnabled(fn: AiFunction): void {
    if (!this.ai().functions[fn].enabled)
      throw new AppException(
        HttpStatus.SERVICE_UNAVAILABLE,
        'FEATURE_DISABLED',
      );
  }

  /** Bookkeeping after the provider answered must not turn into a refusal. */
  private async quietly(
    code: string,
    work: () => Promise<void>,
  ): Promise<void> {
    try {
      await work();
    } catch (error) {
      this.logger.error(code, error);
    }
  }

  private ai(): AiConfig {
    return this.config.get('ai', { infer: true });
  }
}

function unavailable(): AppException {
  return new AppException(HttpStatus.BAD_GATEWAY, 'AI_UNAVAILABLE');
}

function validUsage(usage: TokenUsage | null): TokenUsage | null {
  const isCount = (value: unknown) =>
    typeof value === 'number' && Number.isFinite(value) && value >= 0;
  return usage && isCount(usage.inputTokens) && isCount(usage.outputTokens)
    ? { inputTokens: usage.inputTokens, outputTokens: usage.outputTokens }
    : null;
}
