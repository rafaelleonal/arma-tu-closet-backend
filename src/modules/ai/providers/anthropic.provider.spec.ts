import {
  fakeTransport,
  jsonResponse,
} from '../../../shared/testing/fake-transport';
import type { OutfitChoiceRequest } from '../contracts/outfit-choice.contract';
import { ProviderError } from './ai-provider';
import { AnthropicOutfitProvider } from './anthropic.provider';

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

/** A Messages API response, as the wire carries it. */
function messageResponse(overrides: Record<string, unknown> = {}): Response {
  return jsonResponse({
    id: 'msg_fixture',
    type: 'message',
    role: 'assistant',
    model: 'claude-sonnet-5-5',
    content: [
      { type: 'thinking', thinking: '', signature: 'fixture' },
      { type: 'text', text: '{"index":1}' },
    ],
    stop_reason: 'end_turn',
    stop_sequence: null,
    usage: { input_tokens: 1_450, output_tokens: 200 },
    ...overrides,
  });
}

function providerAnswering(respond: () => Response | Promise<Response>) {
  const { transport, sent } = fakeTransport(respond);
  const provider = new AnthropicOutfitProvider(
    'sk-ant-not-a-real-key',
    'claude-sonnet-5-5',
    transport,
  );
  return { provider, sent };
}

const signal = () => new AbortController().signal;

describe('AnthropicOutfitProvider', () => {
  it('returns the chosen index and the tokens the API reported', async () => {
    const { provider } = providerAnswering(() => messageResponse());

    await expect(provider.choose(outfits, signal())).resolves.toEqual({
      output: { index: 1 },
      usage: { inputTokens: 1_450, outputTokens: 200 },
    });
  });

  it('sends one Messages request with the configured model and key', async () => {
    const { provider, sent } = providerAnswering(() => messageResponse());

    await provider.choose(outfits, signal());

    expect(sent).toHaveLength(1);
    expect(sent[0].url).toMatch(/^https:\/\/api\.anthropic\.com\/v1\/messages/);
    const credentials = [
      sent[0].headers.get('x-api-key'),
      sent[0].headers.get('authorization'),
    ].join(' ');
    expect(credentials).toContain('sk-ant-not-a-real-key');
    expect(sent[0].body.model).toBe('claude-sonnet-5-5');
  });

  it('sends only the attributes of the outfits, as received', async () => {
    const { provider, sent } = providerAnswering(() => messageResponse());

    await provider.choose(outfits, signal());

    expect(sent[0].body.messages).toEqual([
      { role: 'user', content: JSON.stringify(outfits) },
    ]);
    expect(sent[0].body.system).toContain('No agregues prendas');
    expect(sent[0].body.tools).toBeUndefined();
  });

  it('asks for a schema-constrained answer at low effort, within the token ceiling', async () => {
    const { provider, sent } = providerAnswering(() => messageResponse());

    await provider.choose(outfits, signal());

    const { output_config: outputConfig, max_tokens: maxTokens } = sent[0].body;
    expect(outputConfig.effort).toBe('low');
    expect(outputConfig.format.type).toBe('json_schema');
    expect(outputConfig.format.schema.properties.index.type).toBe('integer');
    expect(maxTokens).toBe(1_024);
  });

  it('sends nothing these models reject', async () => {
    const { provider, sent } = providerAnswering(() => messageResponse());

    await provider.choose(outfits, signal());

    // Disabled thinking, a thinking budget, forced tool use, sampling
    // parameters and prefill are each a 400 on Claude Sonnet 5.5 and Opus 5.5.
    const { body } = sent[0];
    expect(body.thinking).toBeUndefined();
    expect(body.tool_choice).toBeUndefined();
    expect(body.temperature).toBeUndefined();
    expect(body.top_p).toBeUndefined();
    expect(body.output_format).toBeUndefined();
    expect(
      body.messages.map((message: { role: string }) => message.role),
    ).toEqual(['user']);
  });

  it('opts into the server-side fallback for policy declines', async () => {
    const { provider, sent } = providerAnswering(() => messageResponse());

    await provider.choose(outfits, signal());

    expect(sent[0].body.fallbacks).toBe('default');
    expect(sent[0].headers.get('anthropic-beta')).toContain(
      'server-side-fallback-2026-07-01',
    );
  });

  it.each([
    ['prose instead of the object', 'I would wear the first one.'],
    ['an empty answer', ''],
  ])('returns no choice for %s', async (_case, text) => {
    const { provider } = providerAnswering(() =>
      messageResponse({ content: [{ type: 'text', text }] }),
    );

    const result = await provider.choose(outfits, signal());

    expect(result.output).toBeNull();
  });

  it('counts cached input as input', async () => {
    const { provider } = providerAnswering(() =>
      messageResponse({
        usage: {
          input_tokens: 100,
          cache_creation_input_tokens: 600,
          cache_read_input_tokens: 750,
          output_tokens: 200,
        },
      }),
    );

    const result = await provider.choose(outfits, signal());

    expect(result.usage).toEqual({ inputTokens: 1_450, outputTokens: 200 });
  });

  it('reports no usage when a substitute model served the answer', async () => {
    const { provider } = providerAnswering(() =>
      messageResponse({
        model: 'claude-sonnet-5',
        usage: {
          input_tokens: 1_450,
          output_tokens: 200,
          iterations: [
            { type: 'message', input_tokens: 1_450, output_tokens: 20 },
            {
              type: 'fallback_message',
              input_tokens: 1_450,
              output_tokens: 180,
            },
          ],
        },
      }),
    );

    const result = await provider.choose(outfits, signal());

    expect(result).toEqual({ output: { index: 1 }, usage: null });
  });

  it.each([
    [
      'the model declines',
      {
        stop_reason: 'refusal',
        stop_details: {
          type: 'refusal',
          category: 'general_harms',
          explanation: null,
        },
        content: [],
      },
    ],
    [
      'the answer is cut at the token ceiling',
      {
        stop_reason: 'max_tokens',
        content: [{ type: 'text', text: '{"index":' }],
      },
    ],
  ])(
    'returns no choice when %s, with the usage to book',
    async (_case, overrides) => {
      const { provider } = providerAnswering(() => messageResponse(overrides));

      const result = await provider.choose(outfits, signal());

      expect(result.output).toBeNull();
      expect(result.usage).toEqual({ inputTokens: 1_450, outputTokens: 200 });
    },
  );

  it.each([401, 429, 529])(
    'reports status %i as not billed, without retrying or keeping the request',
    async (status) => {
      const { provider, sent } = providerAnswering(() =>
        jsonResponse(
          {
            type: 'error',
            error: { type: 'api_error', message: 'canary-4f1d' },
          },
          status,
        ),
      );

      const error = await provider
        .choose(outfits, signal())
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(ProviderError);
      expect(error).toMatchObject({ status, mayHaveBilled: false });
      expect(sent).toHaveLength(1);
      expect(
        JSON.stringify(error, Object.getOwnPropertyNames(error)),
      ).not.toContain('canary-4f1d');
    },
  );

  it('reports a dropped connection as possibly billed', async () => {
    const { provider, sent } = providerAnswering(() => {
      throw new TypeError('fetch failed');
    });

    const error = await provider
      .choose(outfits, signal())
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ProviderError);
    expect(error).toMatchObject({ mayHaveBilled: true, status: undefined });
    expect(sent).toHaveLength(1);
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
    const provider = new AnthropicOutfitProvider(
      'key',
      'claude-opus-5-5',
      transport,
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
