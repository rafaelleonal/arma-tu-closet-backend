import {
  OPENROUTER_PROVIDER,
  SIMULATED_PROVIDER,
  type AiConfig,
} from '../../../config/configuration';
import type {
  GarmentAnalysisProvider,
  OutfitChoiceProvider,
  TryOnProvider,
} from './ai-provider';
import {
  OpenRouterClient,
  OpenRouterGarmentProvider,
  OpenRouterOutfitProvider,
  OpenRouterTryOnProvider,
} from './openrouter.provider';
import {
  SimulatedGarmentProvider,
  SimulatedOutfitProvider,
  SimulatedTryOnProvider,
} from './simulated.provider';

/** Startup validation already requires the key; this guards a wiring mistake. */
function openRouterClient(ai: AiConfig): OpenRouterClient {
  if (!ai.openRouterApiKey)
    throw new Error('The AI provider has no API key configured');
  return new OpenRouterClient(ai.openRouterApiKey);
}

/** The configuration picks the adapter of each function by its provider id. */
export function createGarmentProvider(ai: AiConfig): GarmentAnalysisProvider {
  const settings = ai.functions['garment-analysis'];
  if (settings.provider === SIMULATED_PROVIDER)
    return new SimulatedGarmentProvider();
  if (settings.provider === OPENROUTER_PROVIDER)
    return new OpenRouterGarmentProvider(openRouterClient(ai), settings);
  throw new Error('No adapter registered for the garment analysis provider');
}

export function createOutfitProvider(ai: AiConfig): OutfitChoiceProvider {
  const settings = ai.functions['outfit-choice'];
  if (settings.provider === SIMULATED_PROVIDER)
    return new SimulatedOutfitProvider();
  if (settings.provider === OPENROUTER_PROVIDER)
    return new OpenRouterOutfitProvider(openRouterClient(ai), settings);
  throw new Error('No adapter registered for the outfit choice provider');
}

/**
 * Startup validation already requires the whole route with a real provider;
 * an incomplete one here is a wiring mistake, never a reason to send photos.
 */
export function createTryOnProvider(ai: AiConfig): TryOnProvider {
  const settings = ai.tryOn;
  if (settings.provider === SIMULATED_PROVIDER)
    return new SimulatedTryOnProvider();
  if (settings.provider === OPENROUTER_PROVIDER) {
    const { model, upstreamProvider } = settings;
    if (!model || !upstreamProvider)
      throw new Error('The fitting room has no verified route configured');
    return new OpenRouterTryOnProvider(openRouterClient(ai), {
      model,
      upstreamProvider,
      zeroDataRetention: settings.zeroDataRetention,
      resolution: settings.resolution,
      quality: settings.quality,
    });
  }
  throw new Error('No adapter registered for the fitting room provider');
}
