import { HttpStatus, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { AiConfig, AppConfig } from '../../config/configuration';
import type { MeteredFunction } from '../../shared/ai/ai-function';
import { AppException } from '../../shared/errors/app.exception';
import { SafeLogger } from '../../shared/logging/safe-logger';
import {
  meteringOf,
  spendPeriods,
  usageWindows,
  type SpendPeriod,
  type UsageWindow,
} from './usage.periods';
import { UsageRepository, type ReservationRefusal } from './usage.repository';

/** What was set aside for one provider call, to be settled exactly once. */
export interface Reservation {
  userId: string;
  windows: UsageWindow[];
  spend: SpendPeriod[];
  reservedMicroUsd: number;
}

export interface CallOutcome {
  /** True when the provider answered: the call uses up the person's quota. */
  counted: boolean;
  actualMicroUsd: number;
}

function secondsUntil(instant: Date, now: Date): number {
  return Math.max(1, Math.ceil((instant.getTime() - now.getTime()) / 1000));
}

function refusalToException(
  refusal: ReservationRefusal,
  now: Date,
): AppException {
  if (refusal.kind === 'spend')
    return new AppException(
      HttpStatus.SERVICE_UNAVAILABLE,
      'AI_BUDGET_EXHAUSTED',
      secondsUntil(refusal.period.resetsAt, now),
    );
  const { kind, resetsAt } = refusal.window;
  return new AppException(
    HttpStatus.TOO_MANY_REQUESTS,
    kind === 'minute' ? 'RATE_LIMITED' : 'QUOTA_EXCEEDED',
    secondsUntil(resetsAt, now),
  );
}

@Injectable()
export class UsageService {
  constructor(
    private readonly usage: UsageRepository,
    private readonly config: ConfigService<AppConfig, true>,
    private readonly logger: SafeLogger,
  ) {}

  /**
   * Reserves the person's quota and the budget before the provider is
   * called. This is the only limit that acts before money is spent.
   */
  async reserve(
    userId: string,
    fn: MeteredFunction,
    now: Date,
  ): Promise<Reservation> {
    const ai = this.ai();
    const reservation: Reservation = {
      userId,
      windows: usageWindows(fn, ai, now),
      spend: spendPeriods(ai, now, fn),
      reservedMicroUsd: meteringOf(fn, ai).reserveMicroUsd,
    };
    const refusal = await this.usage.reserve(
      userId,
      reservation.windows,
      reservation.spend,
      reservation.reservedMicroUsd,
    );
    if (refusal) throw refusalToException(refusal, now);
    return reservation;
  }

  /**
   * An attempt always counts against the per-minute rate. The daily and
   * monthly quota only count a call the provider answered.
   */
  async settle(reservation: Reservation, outcome: CallOutcome): Promise<void> {
    await this.usage.settle(
      reservation.userId,
      reservation.windows.map((window) => ({
        window,
        counted: outcome.counted || window.kind === 'minute',
      })),
      reservation.spend,
      reservation.reservedMicroUsd,
      Math.max(0, Math.ceil(outcome.actualMicroUsd)),
    );
  }

  /** Whether one more call of this function still fits in the budget. */
  async hasBudgetFor(fn: MeteredFunction, now: Date): Promise<boolean> {
    const ai = this.ai();
    const periods = spendPeriods(ai, now, fn);
    const committed = await this.usage.readCommittedSpend(
      periods.map((period) => period.period),
    );
    return periods.every(
      (period) =>
        (committed.get(period.period) ?? 0) +
          meteringOf(fn, ai).reserveMicroUsd <=
        period.capMicroUsd,
    );
  }

  async runCleanup(): Promise<{ purged: number }> {
    const counts = { purged: await this.usage.purgeExpiredRows() };
    this.logger.task({ task: 'usage-cleanup', counts });
    return counts;
  }

  private ai(): AiConfig {
    return this.config.get('ai', { infer: true });
  }
}
