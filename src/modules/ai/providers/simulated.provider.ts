import { SIMULATED_PROVIDER } from '../../../config/configuration';
import type {
  GarmentAnalysisProvider,
  OutfitChoiceProvider,
  ProviderResult,
} from './ai-provider';

/**
 * Canned answers with the token counts the plan assumes for a typical call.
 * No inference happens and nothing leaves the process. It cannot be enabled
 * in production: a made-up suggestion must never reach a real closet.
 */
export class SimulatedGarmentProvider implements GarmentAnalysisProvider {
  readonly id = SIMULATED_PROVIDER;

  analyze(): Promise<ProviderResult> {
    return Promise.resolve({
      output: {
        status: 'ok',
        suggestion: {
          name: 'Prenda de prueba',
          category: 'top',
          colors: ['negro'],
        },
      },
      usage: { inputTokens: 1_100, outputTokens: 40 },
      // The plan's estimate for a reduced photo.
      costMicroUsd: 320,
    });
  }
}

export class SimulatedOutfitProvider implements OutfitChoiceProvider {
  readonly id = SIMULATED_PROVIDER;

  choose(): Promise<ProviderResult> {
    return Promise.resolve({
      output: { index: 0 },
      usage: { inputTokens: 1_450, outputTokens: 200 },
      // The plan's estimate for a typical choice.
      costMicroUsd: 4_900,
    });
  }
}
