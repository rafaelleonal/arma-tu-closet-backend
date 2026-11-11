/** The cloud functions a person can allow, and that quotas are counted for. */
export const AI_FUNCTIONS = ['garment-analysis', 'outfit-choice'] as const;
export type AiFunction = (typeof AI_FUNCTIONS)[number];

export function isAiFunction(value: unknown): value is AiFunction {
  return (AI_FUNCTIONS as readonly unknown[]).includes(value);
}
