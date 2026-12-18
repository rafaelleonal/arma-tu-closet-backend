import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { AppConfig, TryOnConfig } from '../../config/configuration';
import { TRY_ON_FUNCTION } from '../../shared/ai/ai-function';
import type { AuthenticatedUser } from '../../shared/auth/authenticated-user';
import { AppException } from '../../shared/errors/app.exception';
import {
  SafeLogger,
  type AiCallLogEntry,
} from '../../shared/logging/safe-logger';
import { IdempotencyService } from '../usage/idempotency.service';
import { UsageService, type Reservation } from '../usage/usage.service';
import { parseImageDataUrl } from './contracts/garment-analysis.contract';
import {
  MAX_TRY_ON_IMAGE_BYTES,
  TRY_ON_INPUT_MAX_SIDE,
  TRY_ON_OUTPUT_MAX_SIDE,
  tryOnOutput,
  garmentsOf,
  type CleanImage,
  type TryOnRequest,
  type TryOnResponse,
} from './contracts/try-on.contract';
import { ImageSanitizer, UnreadableImageError } from './image-sanitizer';
import {
  callWithTimeout,
  costOf,
  ProviderError,
  ProviderTimeout,
  TRY_ON_PROVIDER,
  validUsage,
  type ProviderResult,
  type TokenUsage,
  type TryOnProvider,
} from './providers/ai-provider';

/** Sanitizing and bookkeeping around the provider call, in seconds. */
const LEASE_MARGIN_SECONDS = 60;

/**
 * How one attempt ended. `charged` is what goes to the spend; `counted` says
 * whether it uses up the person's daily and monthly allowance.
 */
type Attempt = { chargedMicroUsd: number } & (
  | { kind: 'generated'; response: TryOnResponse }
  | { kind: 'rejected' }
  | { kind: 'failed'; error: AppException }
);

type AttemptLog = (
  outcome: AiCallLogEntry['outcome'],
  details?: Partial<TokenUsage> & { providerStatus?: number },
) => void;

/**
 * The fitting room (ADR-014): the only place where a photo of a person
 * enters this API. Both photos and the generated picture live in memory for
 * the length of the request and are never stored, logged or cached.
 */
@Injectable()
export class TryOnService {
  constructor(
    @Inject(TRY_ON_PROVIDER) private readonly provider: TryOnProvider,
    private readonly sanitizer: ImageSanitizer,
    private readonly usage: UsageService,
    private readonly idempotency: IdempotencyService,
    private readonly config: ConfigService<AppConfig, true>,
    private readonly logger: SafeLogger,
  ) {}

  /**
   * One garment on one photo of the person. The switch, the shape of both
   * photos, the idempotency key and the reservation all hold before anything
   * is decoded or sent. The app confirmed this send with the person; there
   * is no stored permission to check.
   */
  async generate(
    user: AuthenticatedUser,
    idempotencyKey: unknown,
    body: TryOnRequest,
    now: Date,
  ): Promise<TryOnResponse> {
    const settings = this.settings();
    if (!settings.enabled)
      throw new AppException(
        HttpStatus.SERVICE_UNAVAILABLE,
        'FEATURE_DISABLED',
      );
    const person = parseImageDataUrl(
      body.personImageDataUrl,
      MAX_TRY_ON_IMAGE_BYTES,
    );
    const garments = garmentsOf(body).map((dataUrl) =>
      parseImageDataUrl(dataUrl, MAX_TRY_ON_IMAGE_BYTES),
    );

    // No answer is ever kept, so a claim here is always a fresh one: a key
    // that already ended is refused inside `begin` as ALREADY_PROCESSED.
    const { key } = await this.idempotency.begin(
      user.id,
      idempotencyKey,
      TRY_ON_FUNCTION,
      body,
      Math.ceil(settings.timeoutMs / 1000) + LEASE_MARGIN_SECONDS,
    );
    let reservation: Reservation;
    try {
      reservation = await this.usage.reserve(user.id, TRY_ON_FUNCTION, now);
    } catch (error) {
      await this.idempotency.fail(user.id, key);
      throw error;
    }

    const attempt = await this.attempt(
      settings,
      {
        person: person.bytes,
        garments: garments.map((garment) => garment.bytes),
      },
      reservation,
    );
    await this.quietly('USAGE_SETTLE_FAILED', () =>
      this.usage.settle(reservation, {
        counted: attempt.kind !== 'failed',
        actualMicroUsd: attempt.chargedMicroUsd,
      }),
    );
    // The key is spent as soon as money was, or may have been: the same key
    // never pays for a second picture. Only an attempt that cost nothing
    // leaves it free to be tried again.
    const spent = attempt.kind !== 'failed' || attempt.chargedMicroUsd > 0;
    await this.quietly('IDEMPOTENCY_RECORD_FAILED', () =>
      spent
        ? this.idempotency.complete(user.id, key, null)
        : this.idempotency.fail(user.id, key),
    );

    if (attempt.kind === 'failed') throw attempt.error;
    if (attempt.kind === 'rejected')
      throw new AppException(
        HttpStatus.UNPROCESSABLE_ENTITY,
        'TRY_ON_REJECTED',
      );
    return attempt.response;
  }

  private async attempt(
    settings: TryOnConfig,
    photos: { person: Uint8Array; garments: Uint8Array[] },
    reservation: Reservation,
  ): Promise<Attempt> {
    let clean: { person: CleanImage; garments: CleanImage[] };
    try {
      const [person, ...garments] = await Promise.all(
        [photos.person, ...photos.garments].map((bytes) =>
          this.sanitizer.sanitize(bytes, TRY_ON_INPUT_MAX_SIDE),
        ),
      );
      clean = { person, garments };
    } catch (error) {
      // Nothing was sent, so nothing is charged and the key stays free.
      if (!(error instanceof UnreadableImageError))
        this.logger.error('TRY_ON_SANITIZE_FAILED', error);
      return {
        kind: 'failed',
        error: new AppException(HttpStatus.BAD_REQUEST, 'IMAGE_INVALID'),
        chargedMicroUsd: 0,
      };
    }

    const startedAt = Date.now();
    const log: AttemptLog = (outcome, details) =>
      this.logger.aiCall({
        function: TRY_ON_FUNCTION,
        provider: this.provider.id,
        model: settings.model ?? undefined,
        outcome,
        durationMs: Date.now() - startedAt,
        ...details,
      });

    let result: ProviderResult;
    try {
      result = await callWithTimeout(
        (signal) => this.provider.generate(clean, signal),
        settings.timeoutMs,
      );
    } catch (error) {
      return this.unanswered(error, reservation, log);
    }

    const usage = validUsage(result.usage) ?? undefined;
    const chargedMicroUsd = costOf(result, reservation.reservedMicroUsd);
    const output = tryOnOutput.safeParse(result.output);
    if (output.success && output.data.status === 'refused') {
      log('declined', usage);
      return { kind: 'rejected', chargedMicroUsd };
    }
    try {
      if (!output.success || output.data.status !== 'image')
        throw new UnreadableImageError();
      // Decoded and encoded again: the app never receives provider bytes.
      const picture = await this.sanitizer.sanitize(
        output.data.bytes,
        TRY_ON_OUTPUT_MAX_SIDE,
      );
      log('ok', usage);
      return {
        kind: 'generated',
        response: {
          imageDataUrl: `data:${picture.mediaType};base64,${Buffer.from(
            picture.bytes,
          ).toString('base64')}`,
          simulated: settings.route.simulated,
        },
        chargedMicroUsd,
      };
    } catch {
      log('invalid_output', usage);
      return {
        kind: 'failed',
        error: new AppException(
          HttpStatus.BAD_GATEWAY,
          'TRY_ON_RESPONSE_INVALID',
        ),
        chargedMicroUsd,
      };
    }
  }

  /**
   * No answer arrived. A refusal by the provider's API costs nothing; a
   * timeout or a dropped connection may have been billed, so the reserve is
   * booked as spent.
   */
  private unanswered(
    error: unknown,
    reservation: Reservation,
    log: AttemptLog,
  ): Attempt {
    if (error instanceof ProviderTimeout) {
      log('timeout');
      return {
        kind: 'failed',
        error: new AppException(HttpStatus.GATEWAY_TIMEOUT, 'AI_TIMEOUT'),
        chargedMicroUsd: reservation.reservedMicroUsd,
      };
    }
    const providerError = error instanceof ProviderError ? error : null;
    log('failed', { providerStatus: providerError?.status });
    // Anything else is a defect in an adapter: logged by class, never by content.
    if (!providerError) this.logger.error('AI_PROVIDER_FAILED', error);
    return {
      kind: 'failed',
      error: new AppException(HttpStatus.BAD_GATEWAY, 'AI_UNAVAILABLE'),
      chargedMicroUsd: providerError?.mayHaveBilled
        ? reservation.reservedMicroUsd
        : 0,
    };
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

  private settings(): TryOnConfig {
    return this.config.get('ai', { infer: true }).tryOn;
  }
}
