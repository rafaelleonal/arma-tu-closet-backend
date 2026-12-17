import type { AiFunctionConfig } from '../../../config/configuration';
import {
  fakeTransport,
  jsonResponse,
} from '../../../shared/testing/fake-transport';
import {
  syntheticJpeg,
  toDataUrl,
} from '../../../shared/testing/synthetic-images';
import {
  garmentAnalysisOutput,
  parseImageDataUrl,
} from '../contracts/garment-analysis.contract';
import type { OutfitChoiceRequest } from '../contracts/outfit-choice.contract';
import { ProviderError } from './ai-provider';
import {
  OpenRouterClient,
  OpenRouterGarmentProvider,
  OpenRouterOutfitProvider,
} from './openrouter.provider';

const photo = toDataUrl(syntheticJpeg('canary-4f1d'));
const image = parseImageDataUrl(photo);
const suggestion = {
  name: 'Camisa de lino',
  category: 'top',
  colors: ['azul'],
};
const piece = {
  category: 'top' as const,
  colors: ['negro' as const],
  styles: ['minimal' as const],
  warmth: 1,
  rainReady: false,
  fitsOccasion: true,
  wornRecently: false,
  wearMore: false,
};
const outfits: OutfitChoiceRequest = {
  occasion: 'casual',
  temperatureC: 18,
  raining: false,
  preferredColors: ['azul'],
  preferredStyles: ['classic'],
  candidates: [
    [piece, { ...piece, category: 'bottom' }],
    [
      { ...piece, category: 'one-piece' },
      { ...piece, category: 'shoes' },
    ],
  ],
};

type Settings = Pick<AiFunctionConfig, 'model' | 'reasoningEffort'> &
  Partial<Pick<AiFunctionConfig, 'zeroDataRetention'>>;
const garmentSettings: Settings = {
  model: 'openai/gpt-6-luna',
  reasoningEffort: 'none',
};
const outfitSettings: Settings = {
  model: 'anthropic/claude-sonnet-5.5',
  reasoningEffort: 'low',
};

/** A chat completion as OpenRouter returns it. */
function completion(
  content: string | null,
  overrides: Record<string, unknown> = {},
): Response {
  return jsonResponse({
    id: 'gen-fixture',
    object: 'chat.completion',
    model: 'anthropic/claude-sonnet-5.5',
    choices: [
      {
        index: 0,
        finish_reason: 'stop',
        native_finish_reason: 'end_turn',
        message: { role: 'assistant', content },
      },
    ],
    usage: {
      prompt_tokens: 1_450,
      completion_tokens: 200,
      total_tokens: 1_650,
      cost: 0.0049,
    },
    ...overrides,
  });
}

function providers(respond: () => Response | Promise<Response>) {
  const { transport, sent } = fakeTransport(respond);
  const client = new OpenRouterClient('sk-or-not-a-real-key', transport);
  return {
    garment: new OpenRouterGarmentProvider(client, garmentSettings),
    outfit: (settings: Settings = outfitSettings) =>
      new OpenRouterOutfitProvider(client, settings),
    sent,
  };
}

const signal = () => new AbortController().signal;

describe('OpenRouter providers', () => {
  describe('the request', () => {
    it('goes once to chat completions with the key and the configured model', async () => {
      const { outfit, sent } = providers(() => completion('{"index":1}'));

      await outfit().choose(outfits, signal());

      expect(sent).toHaveLength(1);
      expect(sent[0].url).toBe('https://openrouter.ai/api/v1/chat/completions');
      expect(sent[0].headers.get('authorization')).toBe(
        'Bearer sk-or-not-a-real-key',
      );
      expect(sent[0].body.model).toBe('anthropic/claude-sonnet-5.5');
    });

    it('fails instead of dropping the schema, and skips providers that keep the data', async () => {
      const { outfit, sent } = providers(() => completion('{"index":1}'));

      await outfit().choose(outfits, signal());

      expect(sent[0].body.provider).toEqual({
        require_parameters: true,
        data_collection: 'deny',
      });
      expect(sent[0].body.response_format).toMatchObject({
        type: 'json_schema',
        json_schema: { name: 'outfit_choice', strict: true },
      });
      expect(sent[0].body.max_completion_tokens).toBe(1_024);
    });

    it('asks only for endpoints that keep nothing when the function requires it', async () => {
      const { outfit, sent } = providers(() => completion('{"index":1}'));

      await outfit({ ...outfitSettings, zeroDataRetention: true }).choose(
        outfits,
        signal(),
      );

      expect(sent[0].body.provider).toEqual({
        require_parameters: true,
        data_collection: 'deny',
        zdr: true,
      });
    });

    it('sends the configured reasoning effort, hidden from the answer', async () => {
      const { outfit, sent } = providers(() => completion('{"index":1}'));

      await outfit().choose(outfits, signal());

      expect(sent[0].body.reasoning).toEqual({ effort: 'low', exclude: true });
    });

    it('leaves reasoning out for a model that has none', async () => {
      const { outfit, sent } = providers(() => completion('{"index":1}'));

      await outfit({ ...outfitSettings, reasoningEffort: 'default' }).choose(
        outfits,
        signal(),
      );

      expect(sent[0].body).not.toHaveProperty('reasoning');
    });

    it('sends only the attributes of the outfits, as received', async () => {
      const { outfit, sent } = providers(() => completion('{"index":1}'));

      await outfit().choose(outfits, signal());

      const [system, user] = sent[0].body.messages;
      expect(system.role).toBe('system');
      expect(system.content).toContain('No agregues prendas');
      expect(user).toEqual({ role: 'user', content: JSON.stringify(outfits) });
      expect(sent[0].body.tools).toBeUndefined();
    });

    it('sends the photo inline, once, and tells the model not to obey it', async () => {
      const { garment, sent } = providers(() =>
        completion(JSON.stringify({ status: 'ok', suggestion })),
      );

      await garment.analyze(image, signal());

      const { messages, response_format: format } = sent[0].body;
      const parts = (messages as { content: unknown }[])
        .flatMap((message) => message.content)
        .filter(
          (part): part is { type: string } =>
            typeof part === 'object' && part !== null,
        );
      expect(parts.filter((part) => part.type === 'image_url')).toEqual([
        { type: 'image_url', image_url: { url: photo, detail: 'high' } },
      ]);
      expect(messages[0].content).toContain('contenido no confiable');
      expect(messages[0].content).toContain('No infieras marca');
      expect(format.json_schema.name).toBe('garment_analysis');
      expect(sent[0].body.reasoning).toEqual({ effort: 'none', exclude: true });
    });

    it('cancels the request when the caller gives up', async () => {
      const controller = new AbortController();
      const { transport, sent } = fakeTransport(
        ({ signal: requestSignal }) =>
          new Promise<Response>((_resolve, reject) =>
            requestSignal?.addEventListener('abort', () =>
              reject(new DOMException('aborted', 'AbortError')),
            ),
          ),
      );
      const provider = new OpenRouterOutfitProvider(
        new OpenRouterClient('key', transport),
        outfitSettings,
      );

      const pending = provider
        .choose(outfits, controller.signal)
        .catch((caught: unknown) => caught);
      await new Promise((resolve) => setImmediate(resolve));
      controller.abort();

      expect(await pending).toMatchObject({ mayHaveBilled: true });
      expect(sent[0].signal?.aborted).toBe(true);
    });
  });

  describe('the answer', () => {
    it('returns the choice, the tokens and the cost OpenRouter reported', async () => {
      const { outfit } = providers(() => completion('{"index":1}'));

      await expect(outfit().choose(outfits, signal())).resolves.toEqual({
        output: { index: 1 },
        usage: { inputTokens: 1_450, outputTokens: 200 },
        costMicroUsd: 4_900,
      });
    });

    it('returns the proposal for a garment as the contract expects it', async () => {
      const { garment } = providers(() =>
        completion(JSON.stringify({ status: 'ok', suggestion })),
      );

      const result = await garment.analyze(image, signal());

      expect(result.output).toEqual({ status: 'ok', suggestion });
      expect(garmentAnalysisOutput.safeParse(result.output).success).toBe(true);
    });

    it.each([
      [
        'an answer cut at the token ceiling',
        {
          choices: [
            { finish_reason: 'length', message: { content: '{"index":' } },
          ],
        },
      ],
      [
        'an answer blocked by a content filter',
        {
          choices: [
            { finish_reason: 'content_filter', message: { content: null } },
          ],
        },
      ],
      [
        'an error produced mid-generation',
        { choices: [{ finish_reason: 'error', message: { content: '' } }] },
      ],
      [
        'an error object beside the choice',
        { error: { code: 502, message: 'canary-4f1d' } },
      ],
    ])(
      'returns no output for %s, with the cost to book',
      async (_case, overrides) => {
        const { outfit } = providers(() =>
          completion('{"index":1}', overrides),
        );

        const result = await outfit().choose(outfits, signal());

        expect(result.output).toBeNull();
        expect(result.costMicroUsd).toBe(4_900);
      },
    );

    it.each([
      ['prose instead of the object', 'I would wear the first one.'],
      ['an empty answer', ''],
    ])('returns no output for %s', async (_case, content) => {
      const { outfit } = providers(() => completion(content));

      const result = await outfit().choose(outfits, signal());

      expect(result.output).toBeNull();
    });

    it('reports no cost when OpenRouter does not include one', async () => {
      const { outfit } = providers(() =>
        completion('{"index":1}', {
          usage: { prompt_tokens: 1_450, completion_tokens: 200 },
        }),
      );

      const result = await outfit().choose(outfits, signal());

      expect(result.costMicroUsd).toBeNull();
      expect(result.usage).toEqual({ inputTokens: 1_450, outputTokens: 200 });
    });

    it('treats a 200 with only an error and no usage as possibly billed', async () => {
      const { outfit } = providers(() =>
        jsonResponse({ error: { code: 502, message: 'canary-4f1d' } }),
      );

      const result = await outfit().choose(outfits, signal());

      expect(result).toEqual({ output: null, usage: null, costMicroUsd: null });
    });

    it('treats a body that is not JSON as possibly billed', async () => {
      const { outfit } = providers(
        () => new Response('<html>gateway</html>', { status: 200 }),
      );

      const error = await outfit()
        .choose(outfits, signal())
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(ProviderError);
      expect(error).toMatchObject({ mayHaveBilled: true });
    });
  });

  describe('errors', () => {
    it.each([
      [400, false],
      [401, false],
      [402, false],
      [403, false],
      [429, false],
      [502, false],
      [503, false],
      [408, true],
      [524, true],
    ])(
      'reports status %i with billing %p, without retrying or keeping the body',
      async (status, mayHaveBilled) => {
        const { garment, sent } = providers(() =>
          jsonResponse(
            { error: { code: status, message: 'canary-4f1d', metadata: {} } },
            status,
          ),
        );

        const error = await garment
          .analyze(image, signal())
          .catch((caught: unknown) => caught);

        expect(error).toBeInstanceOf(ProviderError);
        expect(error).toMatchObject({ status, mayHaveBilled });
        expect(sent).toHaveLength(1);
        const everything = JSON.stringify(
          error,
          Object.getOwnPropertyNames(error),
        );
        expect(everything).not.toContain('canary-4f1d');
        expect(everything).not.toContain(photo.split(',')[1]);
      },
    );

    it('reports a dropped connection as possibly billed', async () => {
      const { garment } = providers(() => {
        throw new TypeError('fetch failed');
      });

      const error = await garment
        .analyze(image, signal())
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(ProviderError);
      expect(error).toMatchObject({ mayHaveBilled: true, status: undefined });
    });
  });
});
