/**
 * The text generators Strukt offers for small calls (D24.1). One implementation speaks the chat
 * completions protocol; each flavor only sets where it lives and whether it needs a key. Models
 * are always listed from the endpoint, never named here.
 */

export const GENERATOR_IDS = ['openai', 'openrouter', 'ollama', 'lm-studio', 'openai-compatible'] as const;
export type GeneratorId = (typeof GENERATOR_IDS)[number];

export interface GeneratorFlavor {
  id: GeneratorId;
  displayName: string;
  description: string;
  /** Where it answers unless you give another address. Empty: you give one. */
  baseUrl: string;
  /** A key is needed (OpenAI, OpenRouter). An endpoint on this Mac never needs one. */
  needsKey: boolean;
  /** The key is optional: sent when you saved one (a base URL you give). */
  takesKey: boolean;
  /**
   * The request field for the answer's length. OpenAI's own API takes `max_completion_tokens`
   * (its reasoning models refuse `max_tokens`). The others take `max_tokens`.
   */
  maxTokensField: 'max_tokens' | 'max_completion_tokens';
  /** Its price-list name, for models the list keeps under the provider (`ollama/llama3`). */
  priceProvider?: string;
  /** Sends the OpenAI rate-limit headers (`x-ratelimit-*`). */
  rateLimitHeaders: boolean;
}

export const GENERATOR_FLAVORS: Readonly<Record<GeneratorId, GeneratorFlavor>> = {
  openai: {
    id: 'openai',
    displayName: 'OpenAI',
    description: 'Small calls on an OpenAI model, with your OpenAI API key',
    baseUrl: 'https://api.openai.com/v1',
    needsKey: true,
    takesKey: true,
    maxTokensField: 'max_completion_tokens',
    priceProvider: 'openai',
    rateLimitHeaders: true,
  },
  openrouter: {
    id: 'openrouter',
    displayName: 'OpenRouter',
    description: 'Small calls on any model OpenRouter offers, with your OpenRouter key',
    baseUrl: 'https://openrouter.ai/api/v1',
    needsKey: true,
    takesKey: true,
    maxTokensField: 'max_tokens',
    priceProvider: 'openrouter',
    rateLimitHeaders: false,
  },
  ollama: {
    id: 'ollama',
    displayName: 'Ollama',
    description: 'Small calls on a model Ollama runs on this Mac',
    baseUrl: 'http://127.0.0.1:11434/v1',
    needsKey: false,
    takesKey: false,
    maxTokensField: 'max_tokens',
    priceProvider: 'ollama',
    rateLimitHeaders: false,
  },
  'lm-studio': {
    id: 'lm-studio',
    displayName: 'LM Studio',
    description: 'Small calls on a model LM Studio serves on this Mac',
    baseUrl: 'http://127.0.0.1:1234/v1',
    needsKey: false,
    takesKey: false,
    maxTokensField: 'max_tokens',
    rateLimitHeaders: false,
  },
  'openai-compatible': {
    id: 'openai-compatible',
    displayName: 'Other endpoint',
    description: 'Small calls on any chat completions endpoint you give the address of',
    baseUrl: '',
    needsKey: false,
    takesKey: true,
    maxTokensField: 'max_tokens',
    rateLimitHeaders: false,
  },
};

export const isGeneratorId = (id: string): id is GeneratorId =>
  (GENERATOR_IDS as readonly string[]).includes(id);

/** The Keychain name of a generator's key. */
export const generatorKeySecret = (id: GeneratorId): string => `generator.${id}.apiKey`;

export { cleanBaseUrl, isLocalUrl } from '@strukt/shared';
