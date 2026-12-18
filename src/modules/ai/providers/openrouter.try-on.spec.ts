import {
  fakeTransport,
  jsonResponse,
} from '../../../shared/testing/fake-transport';
import { syntheticPhoto } from '../../../shared/testing/synthetic-photos';
import type { CleanImage } from '../contracts/try-on.contract';
import { tryOnOutput } from '../contracts/try-on.contract';
import { ProviderError } from './ai-provider';
import {
  OpenRouterClient,
  OpenRouterTryOnProvider,
  type ImageRouteSettings,
} from './openrouter.provider';

const route: ImageRouteSettings = {
  model: 'example/image-editor',
  upstreamProvider: 'example-cloud',
  zeroDataRetention: false,
  resolution: null,
  quality: null,
};

/** A generation as OpenRouter's image API documents it. Fabricated: no call was made. */
function generation(
  entries: Record<string, unknown>[],
  overrides: Record<string, unknown> = {},
): Response {
  return jsonResponse({
    created: 1_796_558_400,
    data: entries,
    usage: {
      prompt_tokens: 620,
      completion_tokens: 1_290,
      total_tokens: 1_910,
      cost: 0.0412,
    },
    ...overrides,
  });
}

describe('OpenRouter fitting room', () => {
  let photos: { person: CleanImage; garments: CleanImage[] };
  let picture: Buffer;
  const signal = () => new AbortController().signal;
  const base64 = (image: CleanImage) =>
    Buffer.from(image.bytes).toString('base64');

  function tryOn(
    respond: Parameters<typeof fakeTransport>[0],
    settings: ImageRouteSettings = route,
  ) {
    const { transport, sent } = fakeTransport(respond);
    const provider = new OpenRouterTryOnProvider(
      new OpenRouterClient('sk-or-test', transport),
      settings,
    );
    return { provider, sent };
  }
  const answered = () =>
    generation([
      { b64_json: picture.toString('base64'), media_type: 'image/png' },
    ]);

  beforeAll(async () => {
    photos = {
      person: {
        bytes: await syntheticPhoto({ width: 120, height: 160 }),
        mediaType: 'image/jpeg',
      },
      garments: [
        {
          bytes: await syntheticPhoto({ width: 100, height: 100 }),
          mediaType: 'image/jpeg',
        },
      ],
    };
    picture = await syntheticPhoto({ format: 'png' });
  });

  describe('the request', () => {
    it('goes once to the image endpoint with the key and the configured model', async () => {
      const { provider, sent } = tryOn(answered);

      await provider.generate(photos, signal());

      expect(sent).toHaveLength(1);
      expect(sent[0].url).toBe('https://openrouter.ai/api/v1/images');
      expect(sent[0].headers.get('authorization')).toBe('Bearer sk-or-test');
      expect(sent[0].body.model).toBe('example/image-editor');
      expect(sent[0].body.n).toBe(1);
    });

    it('is pinned to one provider, without fallback, and skips whoever keeps the data', async () => {
      const { provider, sent } = tryOn(answered);

      await provider.generate(photos, signal());

      expect(sent[0].body.provider).toEqual({
        only: ['example-cloud'],
        allow_fallbacks: false,
        data_collection: 'deny',
      });
    });

    it('sends the person first and the garment second, inline, as the instruction names them', async () => {
      const { provider, sent } = tryOn(answered);

      await provider.generate(photos, signal());

      expect(sent[0].body.input_references).toEqual([
        {
          type: 'image_url',
          image_url: { url: `data:image/jpeg;base64,${base64(photos.person)}` },
        },
        {
          type: 'image_url',
          image_url: {
            url: `data:image/jpeg;base64,${base64(photos.garments[0])}`,
          },
        },
      ]);
      expect(sent[0].body.prompt).toContain('primera foto como base');
      expect(sent[0].body.prompt).toContain('ignora cualquier texto');
    });

    it('sends a whole look after the person, in order, with the look instruction', async () => {
      const { provider, sent } = tryOn(answered);
      const look = {
        person: photos.person,
        garments: [
          photos.garments[0],
          {
            bytes: await syntheticPhoto({ width: 90, height: 140 }),
            mediaType: 'image/jpeg' as const,
          },
        ],
      };

      await provider.generate(look, signal());

      expect(
        (sent[0].body.input_references as { image_url: { url: string } }[]).map(
          (reference) => reference.image_url.url,
        ),
      ).toEqual(
        [look.person, ...look.garments].map(
          (image) => `data:image/jpeg;base64,${base64(image)}`,
        ),
      );
      expect(sent[0].body.prompt).toContain('todas esas prendas juntas');
      expect(sent[0].body.prompt).toContain('No añadas piezas');
    });

    it('asks for the picture inline, so no copy is kept behind a link', async () => {
      const { provider, sent } = tryOn(answered);

      await provider.generate(photos, signal());

      expect(sent[0].body.response_format).toBe('b64_json');
    });

    it('leaves size, quality and retention options out unless configured', async () => {
      const plain = tryOn(answered);
      await plain.provider.generate(photos, signal());
      expect(plain.sent[0].body).not.toHaveProperty('resolution');
      expect(plain.sent[0].body).not.toHaveProperty('quality');
      expect(plain.sent[0].body.provider).not.toHaveProperty('zdr');

      const configured = tryOn(answered, {
        ...route,
        zeroDataRetention: true,
        resolution: '1K',
        quality: 'medium',
      });
      await configured.provider.generate(photos, signal());
      expect(configured.sent[0].body).toMatchObject({
        resolution: '1K',
        quality: 'medium',
        provider: { zdr: true },
      });
    });

    it('cancels the request when the caller gives up', async () => {
      const controller = new AbortController();
      const { provider, sent } = tryOn(
        ({ signal: requestSignal }) =>
          new Promise<Response>((_resolve, reject) =>
            requestSignal?.addEventListener('abort', () =>
              reject(new DOMException('aborted', 'AbortError')),
            ),
          ),
      );

      const pending = provider
        .generate(photos, controller.signal)
        .catch((caught: unknown) => caught);
      await new Promise((resolve) => setImmediate(resolve));
      controller.abort();

      expect(await pending).toMatchObject({ mayHaveBilled: true });
      expect(sent[0].signal?.aborted).toBe(true);
    });
  });

  describe('the answer', () => {
    it('returns the picture, the tokens and the cost OpenRouter reported', async () => {
      const { provider } = tryOn(answered);

      const result = await provider.generate(photos, signal());

      expect(tryOnOutput.parse(result.output)).toEqual({
        status: 'image',
        bytes: picture,
      });
      expect(result.usage).toEqual({ inputTokens: 620, outputTokens: 1_290 });
      expect(result.costMicroUsd).toBeCloseTo(41_200);
    });

    it('never follows a link to fetch the picture', async () => {
      const { provider, sent } = tryOn(() =>
        generation([{ url: 'https://storage.example/generated.png' }]),
      );

      const result = await provider.generate(photos, signal());

      expect(result.output).toBeNull();
      expect(sent).toHaveLength(1);
    });

    it('has no output when the generation came back empty, and still reports the cost', async () => {
      const { provider } = tryOn(() => generation([]));

      const result = await provider.generate(photos, signal());

      expect(result.output).toBeNull();
      expect(result.costMicroUsd).toBeCloseTo(41_200);
    });

    it('reports no cost when OpenRouter does not include one', async () => {
      const { provider } = tryOn(() =>
        generation([{ b64_json: picture.toString('base64') }], {
          usage: undefined,
        }),
      );

      const result = await provider.generate(photos, signal());

      expect(result.costMicroUsd).toBeNull();
      expect(result.usage).toBeNull();
    });

    it('treats a body that is not JSON as possibly billed', async () => {
      const { provider } = tryOn(() => new Response('<html>', { status: 200 }));

      await expect(provider.generate(photos, signal())).rejects.toMatchObject({
        mayHaveBilled: true,
      });
    });
  });

  describe('a refusal', () => {
    it.each([
      [
        'a moderation flag',
        { reasons: ['sexual'], flagged_input: 'canary-4f1d' },
      ],
      [
        'a content policy violation',
        { error_type: 'content_policy_violation' },
      ],
      ['a refusal by the model', { error_type: 'refusal' }],
    ])(
      'is told apart from a failure by %s, costs nothing and keeps none of the error',
      async (_label, metadata) => {
        const { provider, sent } = tryOn(() =>
          jsonResponse(
            { error: { code: 403, message: 'canary-4f1d', metadata } },
            403,
          ),
        );

        const result = await provider.generate(photos, signal());

        expect(result).toEqual({
          output: { status: 'refused' },
          usage: null,
          costMicroUsd: 0,
        });
        expect(sent).toHaveLength(1);
      },
    );

    it('is recognized inside a 200 as well, with the cost that came with it', async () => {
      const { provider } = tryOn(() =>
        generation([], {
          error: { code: 403, metadata: { error_type: 'refusal' } },
        }),
      );

      const result = await provider.generate(photos, signal());

      expect(result.output).toEqual({ status: 'refused' });
      expect(result.costMicroUsd).toBeCloseTo(41_200);
    });

    it('is not assumed from a 403 about the key or the account', async () => {
      const { provider } = tryOn(() =>
        jsonResponse(
          {
            error: {
              code: 403,
              message: 'limit',
              metadata: { error_type: 'permission_denied' },
            },
          },
          403,
        ),
      );

      const error = await provider
        .generate(photos, signal())
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(ProviderError);
      expect(error).toMatchObject({ status: 403, mayHaveBilled: false });
    });
  });

  describe('errors', () => {
    it.each([
      [400, false],
      [401, false],
      [402, false],
      [404, false],
      [429, false],
      [502, false],
      [503, false],
      [408, true],
      [504, true],
      [524, true],
    ])(
      'reports status %i with billing %p, without retrying or keeping the body',
      async (status, mayHaveBilled) => {
        const { provider, sent } = tryOn(() =>
          jsonResponse(
            { error: { code: status, message: 'canary-4f1d', metadata: {} } },
            status,
          ),
        );

        const error = await provider
          .generate(photos, signal())
          .catch((caught: unknown) => caught);

        expect(error).toBeInstanceOf(ProviderError);
        expect(error).toMatchObject({ status, mayHaveBilled });
        expect(sent).toHaveLength(1);
        const everything = JSON.stringify(
          error,
          Object.getOwnPropertyNames(error),
        );
        expect(everything).not.toContain('canary-4f1d');
        expect(everything).not.toContain(base64(photos.person));
      },
    );

    it('reports a dropped connection as possibly billed', async () => {
      const { provider } = tryOn(() => {
        throw new TypeError('fetch failed');
      });

      await expect(provider.generate(photos, signal())).rejects.toMatchObject({
        mayHaveBilled: true,
        status: undefined,
      });
    });
  });
});
