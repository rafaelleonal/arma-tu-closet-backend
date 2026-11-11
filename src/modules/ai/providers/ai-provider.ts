import type { AnalysisImage } from '../contracts/garment-analysis.contract';
import type { OutfitChoiceRequest } from '../contracts/outfit-choice.contract';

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

export const GARMENT_ANALYSIS_PROVIDER = Symbol('GARMENT_ANALYSIS_PROVIDER');
export const OUTFIT_CHOICE_PROVIDER = Symbol('OUTFIT_CHOICE_PROVIDER');
