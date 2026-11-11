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
import { ProviderError } from './ai-provider';
import { OpenAiGarmentProvider } from './openai.provider';

const photo = toDataUrl(syntheticJpeg('canary-4f1d'));
const image = parseImageDataUrl(photo);
const suggestion = {
  name: 'Camisa de lino',
  category: 'top',
  colors: ['azul'],
};

/** A Responses API response, as the wire carries it. */
function responsesAnswer(
  text: string,
  overrides: Record<string, unknown> = {},
) {
  return jsonResponse({
    id: 'resp_fixture',
    object: 'response',
    created_at: 0,
    model: 'gpt-6-luna',
    status: 'completed',
    output: [
      {
        id: 'msg_fixture',
        type: 'message',
        role: 'assistant',
        status: 'completed',
        content: [{ type: 'output_text', text, annotations: [] }],
      },
    ],
    usage: { input_tokens: 1_100, output_tokens: 40, total_tokens: 1_140 },
    ...overrides,
  });
}

function providerAnswering(respond: () => Response | Promise<Response>) {
  const { transport, sent } = fakeTransport(respond);
  const provider = new OpenAiGarmentProvider(
    'sk-not-a-real-key',
    'gpt-6-luna',
    transport,
  );
  return { provider, sent };
}

const signal = () => new AbortController().signal;

describe('OpenAiGarmentProvider', () => {
  it('returns the proposal and the tokens the API reported', async () => {
    const { provider } = providerAnswering(() =>
      responsesAnswer(JSON.stringify({ status: 'ok', suggestion })),
    );

    const result = await provider.analyze(image, signal());

    expect(result).toEqual({
      output: { status: 'ok', suggestion },
      usage: { inputTokens: 1_100, outputTokens: 40 },
    });
    expect(garmentAnalysisOutput.safeParse(result.output).success).toBe(true);
  });

  it('sends one Responses request with the configured model and key', async () => {
    const { provider, sent } = providerAnswering(() =>
      responsesAnswer(JSON.stringify({ status: 'ok', suggestion })),
    );

    await provider.analyze(image, signal());

    expect(sent).toHaveLength(1);
    expect(sent[0].url).toBe('https://api.openai.com/v1/responses');
    expect(sent[0].headers.get('authorization')).toBe(
      'Bearer sk-not-a-real-key',
    );
    expect(sent[0].body.model).toBe('gpt-6-luna');
  });

  it('asks OpenAI not to store the request and to answer within a strict schema', async () => {
    const { provider, sent } = providerAnswering(() =>
      responsesAnswer(JSON.stringify({ status: 'ok', suggestion })),
    );

    await provider.analyze(image, signal());

    const { body } = sent[0];
    expect(body.store).toBe(false);
    expect(body.text.format.type).toBe('json_schema');
    expect(body.text.format.strict).toBe(true);
    expect(body.max_output_tokens).toBe(300);
    expect(body.reasoning.effort).toBe('none');
    expect(body.tools).toBeUndefined();
  });

  it('sends the photo inline, once, and tells the model not to obey it', async () => {
    const { provider, sent } = providerAnswering(() =>
      responsesAnswer(JSON.stringify({ status: 'ok', suggestion })),
    );

    await provider.analyze(image, signal());

    const { body } = sent[0];
    const parts = (
      body.input as { role: string; content: { type: string }[] }[]
    )
      .filter((entry) => entry.role === 'user')
      .flatMap((entry) => entry.content);
    expect(parts.filter((part) => part.type === 'input_image')).toEqual([
      { type: 'input_image', image_url: photo, detail: 'high' },
    ]);
    expect(JSON.stringify(body)).toContain('contenido no confiable');
    expect(JSON.stringify(body)).toContain('No infieras marca');
  });

  it.each(['multiple_garments', 'unclear', 'not_garment'])(
    'passes on a photo judged %s without a suggestion',
    async (status) => {
      const { provider } = providerAnswering(() =>
        responsesAnswer(JSON.stringify({ status, suggestion: null })),
      );

      const result = await provider.analyze(image, signal());

      expect(result.output).toEqual({ status, suggestion: null });
    },
  );

  it('returns no proposal for prose instead of the object, with the usage to book', async () => {
    const { provider } = providerAnswering(() =>
      responsesAnswer('It looks like a blue shirt.'),
    );

    const result = await provider.analyze(image, signal());

    expect(result.output).toBeNull();
    expect(result.usage).toEqual({ inputTokens: 1_100, outputTokens: 40 });
  });

  it('returns no proposal when the answer is cut short', async () => {
    const { provider } = providerAnswering(() =>
      responsesAnswer('{"status":"ok","suggestion":{"name":"Cam', {
        status: 'incomplete',
        incomplete_details: { reason: 'max_output_tokens' },
      }),
    );

    const result = await provider.analyze(image, signal());

    expect(result.output).toBeNull();
  });

  it('leaves an answer outside the vocabulary for the contract to reject', async () => {
    const outside = {
      status: 'ok',
      suggestion: { ...suggestion, category: 'hat' },
    };
    const { provider } = providerAnswering(() =>
      responsesAnswer(JSON.stringify(outside)),
    );

    const result = await provider.analyze(image, signal());

    expect(result.output).toEqual(outside);
    expect(garmentAnalysisOutput.safeParse(result.output).success).toBe(false);
  });

  it.each([401, 429, 500])(
    'reports status %i as not billed, without retrying or keeping the photo',
    async (status) => {
      const { provider, sent } = providerAnswering(() =>
        jsonResponse(
          { error: { message: 'canary-4f1d', type: 'api_error' } },
          status,
        ),
      );

      const error = await provider
        .analyze(image, signal())
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(ProviderError);
      expect(error).toMatchObject({ status, mayHaveBilled: false });
      expect(sent).toHaveLength(1);
      // The SDK's own error carries the whole request; this one must not.
      const everything = JSON.stringify(
        error,
        Object.getOwnPropertyNames(error),
      );
      expect(everything).not.toContain(photo.split(',')[1]);
      expect(everything).not.toContain('canary-4f1d');
    },
  );

  it('reports a dropped connection as possibly billed', async () => {
    const { provider } = providerAnswering(() => {
      throw new TypeError('fetch failed');
    });

    const error = await provider
      .analyze(image, signal())
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ProviderError);
    expect(error).toMatchObject({ mayHaveBilled: true, status: undefined });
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
    const provider = new OpenAiGarmentProvider('key', 'gpt-6-luna', transport);

    const pending = provider
      .analyze(image, controller.signal)
      .catch((caught: unknown) => caught);
    await new Promise((resolve) => setImmediate(resolve));
    controller.abort();

    expect(await pending).toMatchObject({ mayHaveBilled: true });
    expect(sent[0].signal?.aborted).toBe(true);
  });
});
