import {
  ANTHROPIC_PROVIDER,
  OPENAI_PROVIDER,
  SIMULATED_PROVIDER,
  type AiConfig,
} from '../../../config/configuration';
import type {
  GarmentAnalysisProvider,
  OutfitChoiceProvider,
} from './ai-provider';
import { AnthropicOutfitProvider } from './anthropic.provider';
import { OpenAiGarmentProvider } from './openai.provider';
import {
  SimulatedGarmentProvider,
  SimulatedOutfitProvider,
} from './simulated.provider';

/** Startup validation already requires the key; this guards a wiring mistake. */
function requireKey(key: string | null): string {
  if (!key) throw new Error('The AI provider has no API key configured');
  return key;
}

/** The configuration picks the adapter of each function by its provider id. */
export function createGarmentProvider(ai: AiConfig): GarmentAnalysisProvider {
  const { provider, model } = ai.functions['garment-analysis'];
  if (provider === SIMULATED_PROVIDER) return new SimulatedGarmentProvider();
  if (provider === OPENAI_PROVIDER)
    return new OpenAiGarmentProvider(requireKey(ai.providerKeys.openai), model);
  throw new Error('No adapter registered for the garment analysis provider');
}

export function createOutfitProvider(ai: AiConfig): OutfitChoiceProvider {
  const { provider, model } = ai.functions['outfit-choice'];
  if (provider === SIMULATED_PROVIDER) return new SimulatedOutfitProvider();
  if (provider === ANTHROPIC_PROVIDER)
    return new AnthropicOutfitProvider(
      requireKey(ai.providerKeys.anthropic),
      model,
    );
  throw new Error('No adapter registered for the outfit choice provider');
}
