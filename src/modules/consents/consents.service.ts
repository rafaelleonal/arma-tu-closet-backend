import { HttpStatus, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { AppConfig } from '../../config/configuration';
import { AI_FUNCTIONS, type AiFunction } from '../../shared/ai/ai-function';
import { AppException } from '../../shared/errors/app.exception';
import { ConsentsRepository } from './consents.repository';

export interface ConsentState {
  function: AiFunction;
  /** Who receives the data today. The permission names this provider. */
  provider: string;
  granted: boolean;
  grantedAt: Date | null;
}

@Injectable()
export class ConsentsService {
  constructor(
    private readonly consents: ConsentsRepository,
    private readonly config: ConfigService<AppConfig, true>,
  ) {}

  async list(userId: string): Promise<ConsentState[]> {
    const active = await this.consents.findActive(userId);
    return AI_FUNCTIONS.map((fn) => {
      const provider = this.providerOf(fn);
      const consent = active.find(
        (row) => row.function === fn && row.provider === provider,
      );
      return {
        function: fn,
        provider,
        granted: !!consent,
        grantedAt: consent?.grantedAt ?? null,
      };
    });
  }

  /**
   * The app sends the provider it showed. If it is no longer the one in use,
   * the person agreed to something else and has to be asked again.
   */
  async grant(
    userId: string,
    fn: AiFunction,
    shownProvider: string,
  ): Promise<ConsentState> {
    if (shownProvider !== this.providerOf(fn))
      throw new AppException(HttpStatus.CONFLICT, 'CONSENT_PROVIDER_MISMATCH');
    await this.consents.grant(userId, fn, shownProvider);
    return this.stateOf(userId, fn);
  }

  async revoke(userId: string, fn: AiFunction): Promise<ConsentState> {
    await this.consents.revoke(userId, fn);
    return this.stateOf(userId, fn);
  }

  /** A permission given for one provider never covers another. */
  async assertGranted(userId: string, fn: AiFunction): Promise<void> {
    if (!(await this.stateOf(userId, fn)).granted)
      throw new AppException(HttpStatus.FORBIDDEN, 'CONSENT_REQUIRED');
  }

  private async stateOf(userId: string, fn: AiFunction): Promise<ConsentState> {
    const states = await this.list(userId);
    return states.find((state) => state.function === fn)!;
  }

  /** E.g. `openrouter:anthropic`: the router and the author of the model. */
  private providerOf(fn: AiFunction): string {
    return this.config.get('ai', { infer: true }).functions[fn].recipient;
  }
}
