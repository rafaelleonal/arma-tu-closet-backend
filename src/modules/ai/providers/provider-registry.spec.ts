import type { AiConfig } from '../../../config/configuration';
import { syntheticPhoto } from '../../../shared/testing/synthetic-photos';
import {
  OpenRouterGarmentProvider,
  OpenRouterOutfitProvider,
  OpenRouterTryOnProvider,
} from './openrouter.provider';
import {
  createGarmentProvider,
  createOutfitProvider,
  createTryOnProvider,
} from './provider-registry';
import {
  SimulatedGarmentProvider,
  SimulatedOutfitProvider,
  SimulatedTryOnProvider,
} from './simulated.provider';

function aiConfig(provider: string, openRouterApiKey: string | null): AiConfig {
  const settings = { provider, model: 'author/model', reasoningEffort: 'low' };
  return {
    functions: { 'garment-analysis': settings, 'outfit-choice': settings },
    tryOn: {
      provider,
      model: 'author/image-model',
      upstreamProvider: 'example-cloud',
    },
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

  describe('the fitting room', () => {
    it('simulates unless a real route is configured, answering with the person’s own photo', async () => {
      const provider = createTryOnProvider(aiConfig('simulated', null));
      const person = {
        bytes: await syntheticPhoto(),
        mediaType: 'image/jpeg' as const,
      };

      expect(provider).toBeInstanceOf(SimulatedTryOnProvider);
      await expect(
        provider.generate(
          { person, garments: [person] },
          new AbortController().signal,
        ),
      ).resolves.toEqual({
        output: { status: 'image', bytes: person.bytes },
        usage: null,
        costMicroUsd: 0,
      });
    });

    it('goes through OpenRouter when its route is configured', () => {
      expect(
        createTryOnProvider(aiConfig('openrouter', 'sk-or-key')),
      ).toBeInstanceOf(OpenRouterTryOnProvider);
    });

    it.each(['model', 'upstreamProvider'])(
      'refuses to build a real route without its %s',
      (missing) => {
        const ai = aiConfig('openrouter', 'sk-or-key');
        Object.assign(ai.tryOn, { [missing]: null });

        expect(() => createTryOnProvider(ai)).toThrow(/no verified route/);
      },
    );

    it('refuses a provider it has no adapter for', () => {
      expect(() =>
        createTryOnProvider(aiConfig('anthropic', 'sk-or-key')),
      ).toThrow(/No adapter/);
    });
  });
});
