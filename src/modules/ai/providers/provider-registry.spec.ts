import type { AiConfig } from '../../../config/configuration';
import {
  OpenRouterGarmentProvider,
  OpenRouterOutfitProvider,
} from './openrouter.provider';
import {
  createGarmentProvider,
  createOutfitProvider,
} from './provider-registry';
import {
  SimulatedGarmentProvider,
  SimulatedOutfitProvider,
} from './simulated.provider';

function aiConfig(provider: string, openRouterApiKey: string | null): AiConfig {
  const settings = { provider, model: 'author/model', reasoningEffort: 'low' };
  return {
    functions: { 'garment-analysis': settings, 'outfit-choice': settings },
    openRouterApiKey,
  } as unknown as AiConfig;
}

describe('provider registry', () => {
  it('uses the simulated providers unless a real one is configured', () => {
    const ai = aiConfig('simulated', null);

    expect(createGarmentProvider(ai)).toBeInstanceOf(SimulatedGarmentProvider);
    expect(createOutfitProvider(ai)).toBeInstanceOf(SimulatedOutfitProvider);
  });

  it('sends both functions through OpenRouter when configured', () => {
    const ai = aiConfig('openrouter', 'sk-or-key');

    const garment = createGarmentProvider(ai);
    const outfit = createOutfitProvider(ai);

    expect(garment).toBeInstanceOf(OpenRouterGarmentProvider);
    expect(outfit).toBeInstanceOf(OpenRouterOutfitProvider);
    expect([garment.id, outfit.id]).toEqual(['openrouter', 'openrouter']);
  });

  it('refuses to build OpenRouter without its key', () => {
    const ai = aiConfig('openrouter', null);

    expect(() => createGarmentProvider(ai)).toThrow(/no API key/);
    expect(() => createOutfitProvider(ai)).toThrow(/no API key/);
  });

  it('refuses a provider it has no adapter for', () => {
    const ai = aiConfig('anthropic', 'sk-or-key');

    expect(() => createGarmentProvider(ai)).toThrow(/No adapter/);
    expect(() => createOutfitProvider(ai)).toThrow(/No adapter/);
  });
});
