import type { AnalysisImage } from '../contracts/garment-analysis.contract';
import type { OutfitChoiceRequest } from '../contracts/outfit-choice.contract';
import type { CleanImage } from '../contracts/try-on.contract';

export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
}

export interface ProviderResult {
  /** Untrusted: validated again at the boundary, whoever the provider is. */
  output: unknown;
  /** For the log. Null when the provider did not report it. */
  usage: TokenUsage | null;
  /**
   * What the call cost, as the provider reported it. Null when unknown: the
   * reserved estimate is booked then.
   */
  costMicroUsd: number | null;
}

/**
 * What an adapter throws when the provider gave no usable response. It keeps
 * the HTTP status and nothing else: the provider's own error can carry the
 * whole request, photo included.
 */
export class ProviderError extends Error {
  constructor(
    /** True when the request may have been processed and billed anyway. */
    public readonly mayHaveBilled: boolean,
    public readonly status?: number,
  ) {
    super('The AI provider did not answer');
    this.name = 'ProviderError';
  }
}

/**
 * Common interface of every provider. An adapter owns the key and the call;
 * limits, permissions and spend are decided before it runs. It must honor the
 * abort signal and must never write the request to a log, disk or cache.
 */
export interface GarmentAnalysisProvider {
  readonly id: string;
  analyze(image: AnalysisImage, signal: AbortSignal): Promise<ProviderResult>;
}

export interface OutfitChoiceProvider {
  readonly id: string;
  choose(
    input: OutfitChoiceRequest,
    signal: AbortSignal,
  ): Promise<ProviderResult>;
}

/**
 * The fitting room's editor (ADR-014). It only ever receives sanitized
 * photos: re-encoded pixels, without metadata. Its output is
 * `{ status: 'image', bytes }` or `{ status: 'refused' }`.
 */
export interface TryOnProvider {
  readonly id: string;
  generate(
    photos: { person: CleanImage; garments: CleanImage[] },
    signal: AbortSignal,
  ): Promise<ProviderResult>;
}

export const GARMENT_ANALYSIS_PROVIDER = Symbol('GARMENT_ANALYSIS_PROVIDER');
export const OUTFIT_CHOICE_PROVIDER = Symbol('OUTFIT_CHOICE_PROVIDER');
export const TRY_ON_PROVIDER = Symbol('TRY_ON_PROVIDER');

/** Thrown by `callWithTimeout` when the provider took too long. */
export class ProviderTimeout extends Error {}

/**
 * Runs a provider call under a deadline. When it passes, the signal is
 * aborted and `ProviderTimeout` is thrown; whatever the call does afterwards
 * is ignored.
 */
export async function callWithTimeout(
  call: (signal: AbortSignal) => Promise<ProviderResult>,
  timeoutMs: number,
): Promise<ProviderResult> {
  const controller = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new ProviderTimeout());
    }, timeoutMs);
  });
  const pending = Promise.resolve().then(() => call(controller.signal));
  // A provider that rejects after the timeout must not crash the process.
  pending.catch(() => undefined);
  try {
    return await Promise.race([pending, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/** The reported cost when it is a usable amount; the reserve otherwise. */
export function costOf(
  result: ProviderResult,
  reservedMicroUsd: number,
): number {
  const cost = result.costMicroUsd;
  return typeof cost === 'number' && Number.isFinite(cost) && cost >= 0
    ? Math.ceil(cost)
    : reservedMicroUsd;
}

export function validUsage(usage: TokenUsage | null): TokenUsage | null {
  const isCount = (value: unknown) =>
    typeof value === 'number' && Number.isFinite(value) && value >= 0;
  return usage && isCount(usage.inputTokens) && isCount(usage.outputTokens)
    ? { inputTokens: usage.inputTokens, outputTokens: usage.outputTokens }
    : null;
}
