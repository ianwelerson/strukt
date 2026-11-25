import Anthropic from '@anthropic-ai/sdk';
import {
  routeModel,
  SECRET_NAMES,
  type Effort,
  type ModelInfo,
  type RateLimitReading,
  type SecretSource,
  type SmallModelProvider,
} from '@strukt/providers';
import { StruktError } from '@strukt/shared';
import { cliComplete, type RunCli } from './cli';
import { agentEnv, authNow, claudeCodeFor, type ClaudeAuthSource } from './provider';
import { backendModelId, claudePrice, SMALL_MODEL } from './models';
import { bundledClaude } from './version';

/** The part of the Anthropic client the small model uses; tests pass a fake. */
export interface MessagesClient {
  messages: Pick<Anthropic['messages'], 'create'>;
}

export interface ClaudeSmallModelOptions {
  secrets: SecretSource;
  model?: string;
  /** Builds the client from the key. Default: the Anthropic SDK. */
  client?: (apiKey: string) => MessagesClient;
  /** How Claude is reached, read on each call. Default: the API key. */
  auth?: ClaudeAuthSource;
  /** Strukt's own copy of Claude Code, or null. Default: the SDK's bundled binary. */
  bundled?: () => string | null;
  /** The Claude Code version the SDK speaks; your CLI must be at least this. Default: the SDK's. */
  claudeCodeVersion?: string | null;
  /** Environment the CLI starts from. Default: the daemon's. */
  baseEnv?: Readonly<Record<string, string | undefined>>;
  /** Runs the CLI (tests pass a fake). */
  runCli?: RunCli;
  /**
   * Automatic model choice (ADR 0039): when it says on, each call takes the small-work route from
   * the account's models (`models`), so a newer small model is used once the account has it.
   * Off or unknown: `model` at low effort.
   */
  auto?: () => boolean;
  models?: () => Promise<ModelInfo[]>;
}

/**
 * Quick completions on Claude Haiku 5.5: with the Anthropic API for a key, else through Claude
 * Code (`claude -p`). With your CLI login that is your `claude`, or Strukt's own copy with a
 * Connect Claude token (ADR 0020). On Bedrock and Vertex it is Strukt's own copy, signed in
 * with your cloud account like sessions are.
 */
export function createClaudeSmallModel(options: ClaudeSmallModelOptions): SmallModelProvider {
  const fixed = options.model ?? SMALL_MODEL;
  const makeClient = options.client ?? ((apiKey: string) => new Anthropic({ apiKey }));
  /** The model and effort the last call used, for accounting. */
  let last: { model: string; effort: Effort } = { model: fixed, effort: 'low' };
  async function pick(): Promise<{ model: string; effort: Effort }> {
    let auto: boolean;
    try {
      auto = options.auto?.() ?? false;
    } catch {
      auto = false;
    }
    if (!auto || !options.models) return { model: fixed, effort: 'low' };
    const route = routeModel('small', await options.models().catch(() => []));
    return route ? { model: route.model, effort: route.effort ?? 'medium' } : { model: fixed, effort: 'low' };
  }
  return {
    id: 'claude-small',
    displayName: 'Claude Haiku',
    get model() {
      return last.model;
    },
    service: 'claude',
    get price() {
      return claudePrice(last.model);
    },
    async complete(request) {
      last = await pick();
      const { model, effort } = last;
      const auth = authNow(options.auth);
      if (auth.kind !== 'api_key') {
        // Bedrock and Vertex: Strukt's own Claude Code with your cloud account's environment,
        // as sessions do. No extra client or cloud SDK to ship.
        const executable =
          auth.kind === 'claude_cli'
            ? ((await claudeCodeFor(options)).executable ?? auth.executable)
            : (options.bundled ?? (() => bundledClaude()))();
        if (!executable)
          throw new StruktError(
            'UNAVAILABLE',
            'Strukt’s copy of Claude Code is missing, so small calls can’t reach your cloud account. Reinstall Strukt.',
          );
        const env = await agentEnv(options);
        const r = await cliComplete(
          executable,
          {
            system: request.system,
            prompt: request.prompt,
            model: backendModelId(model, auth),
            ...(request.schema ? { schema: request.schema } : {}),
          },
          { env, ...(options.runCli ? { run: options.runCli } : {}) },
        );
        // Callers parse the text as JSON when they asked for a schema, as with the API.
        const text = request.schema && r.structured !== undefined ? JSON.stringify(r.structured) : r.text;
        return { text, model, usage: r.usage };
      }
      const apiKey = await options.secrets.get(SECRET_NAMES.anthropicApiKey);
      if (!apiKey)
        throw new StruktError(
          'UNAVAILABLE',
          'Claude needs an Anthropic API key. Add one in Settings, under Connections.',
        );
      const pending = makeClient(apiKey).messages.create({
        model,
        max_tokens: request.maxTokens ?? 4000,
        system: request.system,
        messages: [{ role: 'user', content: request.prompt }],
        output_config: {
          effort,
          ...(request.schema ? { format: { type: 'json_schema' as const, schema: request.schema } } : {}),
        },
      });
      // The real client can hand back the HTTP response too; its headers carry the rate limit.
      const withResponse = (
        pending as { withResponse?: () => Promise<{ data: unknown; response: Response }> }
      ).withResponse;
      const { data, response: http } = withResponse
        ? await withResponse.call(pending)
        : { data: await pending, response: undefined };
      const response = data as Anthropic.Message;
      if (response.stop_reason === 'refusal')
        throw new StruktError('UNAVAILABLE', 'Claude declined to write this. Edit the text yourself.');
      const text = response.content
        .map((block) => (block.type === 'text' ? block.text : ''))
        .join('')
        .trim();
      const u = response.usage;
      const rateLimit = http ? rateLimitFrom(http.headers, response.model) : undefined;
      return {
        text,
        model: response.model,
        ...(rateLimit ? { rateLimit } : {}),
        usage: {
          input: u.input_tokens,
          output: u.output_tokens,
          cacheRead: u.cache_read_input_tokens ?? 0,
          cacheWrite: u.cache_creation_input_tokens ?? 0,
        },
      };
    },
  };
}

/**
 * The Anthropic API's rate-limit headers as a reading: the tightest of tokens and requests per
 * minute. Undefined when the response has none (Bedrock, Vertex, proxies).
 */
export function rateLimitFrom(
  headers: Pick<Headers, 'get'>,
  model: string,
): Omit<RateLimitReading, 'at'> | undefined {
  let best: Omit<RateLimitReading, 'at'> | undefined;
  for (const [kind, limit] of [
    ['tokens', 'tokens per minute'],
    ['input-tokens', 'input tokens per minute'],
    ['output-tokens', 'output tokens per minute'],
    ['requests', 'requests per minute'],
  ] as const) {
    const max = Number(headers.get(`anthropic-ratelimit-${kind}-limit`));
    const left = Number(headers.get(`anthropic-ratelimit-${kind}-remaining`));
    if (!Number.isFinite(max) || max <= 0 || !Number.isFinite(left)) continue;
    const used = Math.min(1, Math.max(0, 1 - left / max));
    if (best && best.used >= used) continue;
    const reset = Date.parse(headers.get(`anthropic-ratelimit-${kind}-reset`) ?? '');
    best = {
      service: 'claude',
      model,
      limit,
      used,
      source: 'API headers',
      ...(Number.isFinite(reset) ? { resetsAt: reset } : {}),
    };
  }
  return best;
}
