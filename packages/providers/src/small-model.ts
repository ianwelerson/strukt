import type { ModelPrice, TokenUsage } from './agent';
import type { RateLimitReading } from './calls';

/**
 * The small-model kind: one quick completion, no tools. Used for handovers, summaries and
 * titles, where a large agent session would be slow and costly.
 */
export interface SmallModelRequest {
  system: string;
  prompt: string;
  /** A JSON Schema the answer must follow. The answer's text is then JSON. */
  schema?: Record<string, unknown>;
  maxTokens?: number;
}

export interface SmallModelResult {
  text: string;
  model: string;
  usage: TokenUsage;
  /** The provider's rate-limit reading from this call's response, when it reports one. */
  rateLimit?: Omit<RateLimitReading, 'at'>;
}

export interface SmallModelProvider {
  readonly id: string;
  readonly displayName: string;
  /** The model it calls, for usage accounting. */
  readonly model: string;
  /** The service its calls reach, for Activity (`claude`). Defaults to the id. */
  readonly service?: string;
  /** List price of `model`, for estimating what its calls cost. */
  readonly price?: ModelPrice;
  complete(request: SmallModelRequest): Promise<SmallModelResult>;
  /** The models it can use, read from the service without spending tokens (text generators). */
  listModels?(): Promise<string[]>;
  /**
   * Where a call goes when this one fails (D24.3): Claude's small model for a text generator,
   * while Claude is connected. The call that failed and the one that answered both show in
   * Activity.
   */
  fallback?(): SmallModelProvider | undefined;
}
