import Anthropic from '@anthropic-ai/sdk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import { z } from 'zod';
import { ANTHROPIC_PROVIDER } from '../../../config/configuration';
import type { OutfitChoiceRequest } from '../contracts/outfit-choice.contract';
import {
  ProviderError,
  type OutfitChoiceProvider,
  type ProviderResult,
} from './ai-provider';

/**
 * The spend reserve assumes this ceiling. Thinking counts toward it, so a
 * response cut short here comes back without a choice and is rejected.
 */
const MAX_OUTPUT_TOKENS = 1_024;
const FALLBACK_BETA = 'server-side-fallback-2026-07-01';

const CRITERIA = `Elige el índice (desde cero) de una combinación existente.
1. Prioriza la ocasión y la comodidad térmica. Usa fitsOccasion, warmth (0–3), temperatura y lluvia; si llueve, prioriza calzado y capa marcados para lluvia.
2. Entre opciones igual de prácticas, favorece los estilos y colores explícitos de la persona y una paleta coherente. Evita mezclar varios colores de acento sin intención clara.
3. En empate, favorece prendas que quiere usar más y evita las usadas recientemente.
Usa únicamente los datos recibidos. No agregues prendas ni infieras género, materiales, gustos o características no indicadas. Si hay empate, elige el primer índice entre las opciones empatadas.`;

/** What the model is asked for. The API validates the range again afterwards. */
const choice = z.object({
  index: z
    .number()
    .int()
    .describe('Zero-based position of the chosen outfit in candidates'),
});

/**
 * Picks one of the outfits the phone already found valid. Only their
 * attributes are sent: no names, photos or identifiers.
 */
export class AnthropicOutfitProvider implements OutfitChoiceProvider {
  readonly id = ANTHROPIC_PROVIDER;
  private readonly client: Anthropic;

  constructor(
    apiKey: string,
    private readonly model: string,
    transport?: typeof fetch,
  ) {
    this.client = new Anthropic({
      apiKey,
      // A retry would spend again outside the reservation made for this call.
      maxRetries: 0,
      // The SDK's own logging can include request content.
      logLevel: 'off',
      ...(transport ? { fetch: transport } : {}),
    });
  }

  async choose(
    input: OutfitChoiceRequest,
    signal: AbortSignal,
  ): Promise<ProviderResult> {
    // `create`, not `parse`: `parse` throws on an answer cut short, and the
    // tokens of that answer still have to be booked.
    const message = await this.client.beta.messages
      .create(
        {
          model: this.model,
          max_tokens: MAX_OUTPUT_TOKENS,
          system: CRITERIA,
          messages: [{ role: 'user', content: JSON.stringify(input) }],
          // Thinking stays adaptive, the only mode these models accept; a
          // bounded choice needs little of it.
          output_config: { effort: 'low', format: zodOutputFormat(choice) },
          // If the model declines for policy reasons, Anthropic retries on
          // its default substitute within the same call.
          betas: [FALLBACK_BETA],
          fallbacks: 'default',
        },
        { signal },
      )
      .catch((error: unknown) => {
        throw toProviderError(error);
      });

    const servedByFallback = (message.usage.iterations ?? []).some(
      (iteration) => iteration.type === 'fallback_message',
    );
    return {
      output: readChoice(message),
      // A substitute model has its own price, so the estimate is booked.
      usage: servedByFallback
        ? null
        : {
            inputTokens:
              message.usage.input_tokens +
              (message.usage.cache_creation_input_tokens ?? 0) +
              (message.usage.cache_read_input_tokens ?? 0),
            outputTokens: message.usage.output_tokens,
          },
    };
  }
}

/**
 * A refusal or an answer cut at the token ceiling carries no choice. The
 * answer is read by block type: it can begin with thinking blocks.
 */
function readChoice(message: Anthropic.Beta.BetaMessage): unknown {
  if (message.stop_reason !== 'end_turn') return null;
  const text = message.content
    .filter((block) => block.type === 'text')
    .map((block) => block.text)
    .join('');
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

function toProviderError(error: unknown): unknown {
  // Cancelled or cut mid-flight: the request may have been processed.
  if (
    error instanceof Anthropic.APIUserAbortError ||
    error instanceof Anthropic.APIConnectionError
  )
    return new ProviderError(true);
  // The API answered with an error status: nothing was generated.
  if (error instanceof Anthropic.APIError) {
    const status: unknown = error.status;
    return new ProviderError(
      false,
      typeof status === 'number' ? status : undefined,
    );
  }
  return error;
}
