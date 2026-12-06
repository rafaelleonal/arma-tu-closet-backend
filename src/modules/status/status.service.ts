import { HttpStatus, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { AppConfig, TryOnRoute } from '../../config/configuration';
import {
  TRY_ON_FUNCTION,
  type MeteredFunction,
} from '../../shared/ai/ai-function';
import { AppException } from '../../shared/errors/app.exception';
import { SafeLogger } from '../../shared/logging/safe-logger';
import { UsageService } from '../usage/usage.service';
import { StatusRepository } from './status.repository';

export interface ServiceStatus {
  status: 'ok';
  version: string;
  features: {
    garmentAnalysis: { enabled: boolean };
    outfitChoice: { enabled: boolean };
    /**
     * The fitting room has its own switch. `route` says who would receive
     * the photos and for how long; the app writes its confirmation from it.
     * Null whenever the fitting room is off.
     */
    tryOn: { enabled: boolean; route: TryOnRoute | null };
  };
}

/** How long an instance trusts its last look at the budget. */
const BUDGET_CACHE_MS = 15_000;

@Injectable()
export class StatusService {
  private readonly budgetCache = new Map<
    MeteredFunction,
    { hasBudget: boolean; checkedAt: number }
  >();

  constructor(
    private readonly config: ConfigService<AppConfig, true>,
    private readonly repository: StatusRepository,
    private readonly usage: UsageService,
    private readonly logger: SafeLogger,
  ) {}

  /**
   * What the app asks before offering a cloud function. A function is off
   * when its switch is off or the spend cap is reached; either way the app
   * keeps the manual path and never shows it as an error.
   */
  async getStatus(now: Date): Promise<ServiceStatus> {
    const [garmentAnalysis, outfitChoice, tryOn] = await Promise.all([
      this.isAvailable('garment-analysis', now),
      this.isAvailable('outfit-choice', now),
      this.isAvailable(TRY_ON_FUNCTION, now),
    ]);
    const { route } = this.config.get('ai', { infer: true }).tryOn;
    return {
      status: 'ok',
      version: this.config.get('appVersion', { infer: true }),
      features: {
        garmentAnalysis: { enabled: garmentAnalysis },
        outfitChoice: { enabled: outfitChoice },
        tryOn: { enabled: tryOn, route: tryOn ? route : null },
      },
    };
  }

  async checkHealth(): Promise<{ database: 'ok' }> {
    try {
      await this.repository.pingDatabase();
    } catch (error) {
      this.logger.error('DATABASE_UNREACHABLE', error);
      throw new AppException(
        HttpStatus.SERVICE_UNAVAILABLE,
        'SERVICE_UNAVAILABLE',
      );
    }
    return { database: 'ok' };
  }

  private async isAvailable(fn: MeteredFunction, now: Date): Promise<boolean> {
    const ai = this.config.get('ai', { infer: true });
    const { enabled } = fn === TRY_ON_FUNCTION ? ai.tryOn : ai.functions[fn];
    if (!enabled) return false;
    const cached = this.budgetCache.get(fn);
    if (cached && now.getTime() - cached.checkedAt < BUDGET_CACHE_MS)
      return cached.hasBudget;
    const hasBudget = await this.usage.hasBudgetFor(fn, now).catch((error) => {
      // Unknown spend is treated as no budget: the function stays off.
      this.logger.error('BUDGET_CHECK_FAILED', error);
      return false;
    });
    this.budgetCache.set(fn, { hasBudget, checkedAt: now.getTime() });
    return hasBudget;
  }
}
