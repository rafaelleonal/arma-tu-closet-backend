/** The cloud functions a person can allow with a stored permission. */
export const AI_FUNCTIONS = ['garment-analysis', 'outfit-choice'] as const;
export type AiFunction = (typeof AI_FUNCTIONS)[number];

export function isAiFunction(value: unknown): value is AiFunction {
  return (AI_FUNCTIONS as readonly unknown[]).includes(value);
}

/**
 * The fitting room (ADR-014). It is not an `AiFunction` on purpose: the app
 * confirms every send, so there is no stored permission to grant or revoke.
 */
export const TRY_ON_FUNCTION = 'try-on';

/** Everything quotas, spend and idempotency keys are counted for. */
export type MeteredFunction = AiFunction | typeof TRY_ON_FUNCTION;
