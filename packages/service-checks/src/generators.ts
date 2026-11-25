/**
 * The text generator checks (D24.5): one tiny call per generator, ready for when an account is
 * lent. Each lists the endpoint's models (free), then asks for one word and for a small JSON
 * answer. Ollama and LM Studio run on this Mac with no account: they are checked whenever they
 * answer, and cost nothing. The paid ones need a key and a model you name, so nothing is spent
 * on a model you didn't pick.
 */
import {
  createTextGenerator,
  GENERATOR_FLAVORS,
  isLocalUrl,
  type GeneratorId,
} from '@strukt/provider-openai-compatible';
import type { Fetch, SecretSource } from '@strukt/providers';
import type { ServiceCheck } from './run';

export interface GeneratorCheckOptions {
  id: GeneratorId & ('openai' | 'openrouter' | 'ollama' | 'lm-studio' | 'openai-compatible');
  secrets: SecretSource;
  /** Its address, when not its own (`STRUKT_CHECK_<ID>_URL`). Required for an address you give. */
  baseUrl?: string;
  /** The model to try (`STRUKT_CHECK_<ID>_MODEL`). On this Mac, the first one it lists otherwise. */
  model?: string;
  fetch?: Fetch;
}

/** Models that can't chat (embeddings, speech): never picked on their own. */
const NOT_CHAT = /embed|whisper|tts|rerank|moderation|dall-e|image/i;

export function generatorCheck(options: GeneratorCheckOptions): ServiceCheck {
  const flavor = GENERATOR_FLAVORS[options.id];
  const baseUrl = options.baseUrl?.trim() || flavor.baseUrl;
  const local = Boolean(baseUrl) && isLocalUrl(baseUrl);
  let model = options.model?.trim() ?? '';
  const generator = createTextGenerator({
    flavor,
    secrets: options.secrets,
    config: () => ({ baseUrl, model }),
    ...(options.fetch ? { fetch: options.fetch } : {}),
  });
  const envName = options.id.toUpperCase().replace(/-/g, '_');

  return {
    id: options.id,
    name: flavor.displayName,
    async ready() {
      if (!baseUrl) return `no address: set STRUKT_CHECK_${envName}_URL.`;
      if (local) {
        // On this Mac: checked whenever it answers. Not running isn't a failure of Strukt's.
        try {
          await generator.listModels();
        } catch {
          return `${flavor.displayName} isn't running at ${baseUrl}.`;
        }
        return null;
      }
      if (flavor.needsKey && !(await options.secrets.get(`generator.${options.id}.apiKey`)))
        return `no ${flavor.displayName} key in the environment or the Keychain.`;
      if (!model) return `no model named: set STRUKT_CHECK_${envName}_MODEL to the one to try.`;
      return null;
    },
    steps: [
      {
        name: 'List models',
        async run() {
          const models = await generator.listModels();
          if (!models.length) throw new Error(`${flavor.displayName} lists no models.`);
          if (!model) {
            model = models.find((m) => !NOT_CHAT.test(m)) ?? '';
            if (!model) throw new Error(`${flavor.displayName} lists no model that chats.`);
          } else if (!models.includes(model)) {
            throw new Error(`${flavor.displayName} doesn't list ${model}.`);
          }
          return `${models.length} listed. Trying ${model}.`;
        },
      },
      {
        name: 'One tiny call',
        // A model on this Mac costs nothing; one with an account does, so a read-only run skips it.
        spends: !local,
        timeoutMs: 120_000,
        async run() {
          const started = Date.now();
          const r = await generator.complete({
            system: 'Answer with one word.',
            prompt: 'Say ready.',
            maxTokens: 16,
          });
          if (!r.text.trim()) throw new Error('The answer was empty.');
          return `${r.model} answered in ${Date.now() - started} ms, ${r.usage.input + r.usage.cacheRead} tokens in, ${r.usage.output} out.`;
        },
      },
      {
        name: 'JSON answer',
        spends: !local,
        timeoutMs: 120_000,
        async run() {
          const r = await generator.complete({
            system: 'Answer in JSON.',
            prompt: 'Give the word ready as the field word.',
            schema: { type: 'object', properties: { word: { type: 'string' } }, required: ['word'] },
            maxTokens: 64,
          });
          const parsed = JSON.parse(r.text) as { word?: unknown };
          if (typeof parsed.word !== 'string') throw new Error('The answer had no word.');
          return `The JSON answer checked out (${parsed.word.slice(0, 20)}).`;
        },
      },
    ],
  };
}
