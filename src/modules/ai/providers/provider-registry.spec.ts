import type { AiConfig } from '../../../config/configuration';
import { AnthropicOutfitProvider } from './anthropic.provider';
import { OpenAiGarmentProvider } from './openai.provider';
import {
  createGarmentProvider,
  createOutfitProvider,
} from './provider-registry';
import {
  SimulatedGarmentProvider,
  SimulatedOutfitProvider,
} from './simulated.provider';

function aiConfig(
  garmentProvider: string,
  outfitProvider: string,
  providerKeys: AiConfig['providerKeys'] = { openai: null, anthropic: null },
): AiConfig {
  return {
    functions: {
      'garment-analysis': { provider: garmentProvider, model: 'gpt-6-luna' },
      'outfit-choice': { provider: outfitProvider, model: 'claude-sonnet-5-5' },
    },
    providerKeys,
  } as unknown as AiConfig;
}

describe('provider registry', () => {
  it('uses the simulated providers unless a real one is configured', () => {
    const ai = aiConfig('simulated', 'simulated');

    expect(createGarmentProvider(ai)).toBeInstanceOf(SimulatedGarmentProvider);
    expect(createOutfitProvider(ai)).toBeInstanceOf(SimulatedOutfitProvider);
  });

  it('gives photos to OpenAI and outfit choices to Anthropic', () => {
    const ai = aiConfig('openai', 'anthropic', {
      openai: 'openai-key',
      anthropic: 'anthropic-key',
    });

    const garment = createGarmentProvider(ai);
    const outfit = createOutfitProvider(ai);

    expect(garment).toBeInstanceOf(OpenAiGarmentProvider);
    expect(outfit).toBeInstanceOf(AnthropicOutfitProvider);
    // The id is what a person's permission names.
    expect([garment.id, outfit.id]).toEqual(['openai', 'anthropic']);
  });

  it('refuses to build a real provider without its key', () => {
    const ai = aiConfig('openai', 'anthropic');

    expect(() => createGarmentProvider(ai)).toThrow(/no API key/);
    expect(() => createOutfitProvider(ai)).toThrow(/no API key/);
  });

  it('refuses a provider it has no adapter for', () => {
    const ai = aiConfig('anthropic', 'openai', {
      openai: 'openai-key',
      anthropic: 'anthropic-key',
    });

    expect(() => createGarmentProvider(ai)).toThrow(/No adapter/);
    expect(() => createOutfitProvider(ai)).toThrow(/No adapter/);
  });
});
