import { HttpStatus, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { AppConfig } from '../../config/configuration';
import type { AiFunction } from '../../shared/ai/ai-function';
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
  };
}

/** How long an instance trusts its last look at the budget. */
const BUDGET_CACHE_MS = 15_000;

@Injectable()
export class StatusService {
  private readonly budgetCache = new Map<
    AiFunction,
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
    const [garmentAnalysis, outfitChoice] = await Promise.all([
      this.isAvailable('garment-analysis', now),
      this.isAvailable('outfit-choice', now),
    ]);
    return {
      status: 'ok',
      version: this.config.get('appVersion', { infer: true }),
      features: {
        garmentAnalysis: { enabled: garmentAnalysis },
        outfitChoice: { enabled: outfitChoice },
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

  private async isAvailable(fn: AiFunction, now: Date): Promise<boolean> {
    const { enabled } = this.config.get('ai', { infer: true }).functions[fn];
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
