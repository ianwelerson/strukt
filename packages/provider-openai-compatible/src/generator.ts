/**
 * One SmallModelProvider for any chat completions endpoint (D24.1): OpenAI, OpenRouter, Ollama,
 * LM Studio or an address you give. Plain HTTP with fetch, no client library. The key, when one
 * is needed, is read from the Keychain on each call and sent only in the Authorization header.
 * An endpoint on this Mac needs no key, works offline and costs nothing.
 */
import {
  requestJson,
  type Fetch,
  type ModelPrice,
  type RateLimitReading,
  type SecretSource,
  type SmallModelProvider,
  type SmallModelRequest,
  type SmallModelResult,
} from '@strukt/providers';
import { cleanBaseUrl, isLocalUrl, StruktError } from '@strukt/shared';
import { z } from 'zod';
import { generatorKeySecret, type GeneratorFlavor } from './flavors';

/** What you set for a generator: its address (when not the flavor's own) and its model. */
export interface GeneratorConfig {
  baseUrl?: string;
  model?: string;
}

export interface GeneratorOptions {
  flavor: GeneratorFlavor;
  secrets: SecretSource;
  /** Your settings for it, read on each call. */
  config: () => GeneratorConfig;
  /** The price table (D24.4). Not used for an endpoint on this Mac. */
  price?: (model: string, provider?: string) => ModelPrice | undefined;
  fetch?: Fetch;
  /** Where a failed call goes (D24.3): Claude's small model, while it is registered. */
  fallback?: () => SmallModelProvider | undefined;
}

export interface TextGenerator extends SmallModelProvider {
  /** Where it answers now. Empty when you haven't given an address yet. */
  baseUrl(): string;
  /** It runs on this Mac. */
  local(): boolean;
  /** The models the endpoint lists, by id. Free: no tokens are spent. */
  listModels(): Promise<string[]>;
}

const FREE: ModelPrice = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
/** Small calls ask for short answers. Reasoning models think first, so the floor leaves room. */
const MIN_ANSWER_TOKENS = 1024;

/** The parts of a chat completions answer Strukt reads. */
const Completion = z.object({
  model: z.string().optional(),
  choices: z
    .array(
      z.object({
        message: z
          .object({ content: z.string().nullable().optional(), refusal: z.string().nullable().optional() })
          .optional(),
        finish_reason: z.string().nullable().optional(),
      }),
    )
    .min(1),
  usage: z
    .object({
      prompt_tokens: z.number().optional(),
      completion_tokens: z.number().optional(),
      prompt_tokens_details: z.object({ cached_tokens: z.number().optional() }).nullable().optional(),
    })
    .nullable()
    .optional(),
});

const ModelList = z.object({ data: z.array(z.object({ id: z.string() })) });

export function createTextGenerator(options: GeneratorOptions): TextGenerator {
  const { flavor } = options;
  const name = flavor.displayName;
  /** Models whose endpoint refused `response_format` once: ask them for JSON in words. */
  const noSchema = new Set<string>();

  const baseUrl = () => (options.config().baseUrl?.trim() || flavor.baseUrl).replace(/\/+$/, '');
  const local = () => isLocalUrl(baseUrl());
  const model = () => options.config().model?.trim() ?? '';

  async function headers(): Promise<Record<string, string>> {
    if (!flavor.takesKey) return {};
    const key = await options.secrets.get(generatorKeySecret(flavor.id));
    if (!key) {
      // An endpoint on this Mac needs none. One that has a key saved still gets it.
      if (flavor.needsKey && !local())
        throw new StruktError(
          'UNAUTHORIZED',
          `${name} needs an API key. Add one in Settings › AI › Small calls.`,
        );
      return {};
    }
    return { authorization: `Bearer ${key}` };
  }

  function where(): string {
    const url = baseUrl();
    if (!url)
      throw new StruktError(
        'UNAVAILABLE',
        `${name} has no address yet. Give one in Settings › AI › Small calls.`,
      );
    const clean = cleanBaseUrl(url);
    if (!clean)
      throw new StruktError(
        'INVALID_INPUT',
        `${name}'s address can't be used. Use https, or plain http only on this Mac.`,
      );
    return clean;
  }

  /**
   * A 429 that is not a pace limit: the account has no credit left. Waiting doesn't help, so it
   * says so instead of "slow down".
   */
  const outOfCredit = (status: number, body: unknown) => {
    const error = (body as { error?: { code?: unknown; type?: unknown } } | undefined)?.error;
    if (status !== 429 || !error || typeof error !== 'object') return undefined;
    if (error.code !== 'insufficient_quota' && error.type !== 'insufficient_quota') return undefined;
    return new StruktError(
      'UNAVAILABLE',
      `${name} says the account is out of credit. Add credit or raise its limit there, then try again.`,
      { details: { agentError: 'billing' } },
    );
  };

  /** Errors from the endpoint, from your side. Never the key or the headers. */
  const explain = ({ status, detail }: { status: number; detail: string | undefined }) => {
    if (status === 401 || status === 403)
      return new StruktError(
        'UNAUTHORIZED',
        `${name} didn't accept the key. Add it again in Settings › AI › Small calls.`,
      );
    if (status === 404)
      return new StruktError(
        'NOT_FOUND',
        detail ? `${name}: ${detail.slice(0, 300)}` : `${name} has no chat completions at ${baseUrl()}.`,
      );
    return undefined;
  };

  async function call<T>(path: string, init: { method: 'GET' | 'POST'; body?: unknown; record: boolean }) {
    const url = `${where()}${path}`;
    const isLocal = local();
    try {
      return await requestJson<T>({
        url,
        method: init.method,
        headers: await headers(),
        ...(init.body === undefined ? {} : { body: init.body }),
        service: name,
        // A model on this Mac may load first.
        timeoutMs: isLocal ? 120_000 : 60_000,
        local: isLocal,
        record: init.record,
        explain: (f) =>
          outOfCredit(f.status, f.body) ??
          explain({ status: f.status, detail: f.detail }) ??
          withDetail(f.status, f.detail),
        ...(options.fetch ? { fetch: options.fetch } : {}),
      });
    } catch (error) {
      // Nothing answered on this Mac: the app isn't running, or listens elsewhere.
      if (isLocal && error instanceof StruktError && error.code === 'UNAVAILABLE' && error.cause)
        throw new StruktError(
          'UNAVAILABLE',
          `${name} isn't answering at ${baseUrl()}. Start it, or check the address in Settings › AI › Small calls.`,
          { cause: error.cause },
        );
      throw error;
    }
  }

  /** The endpoint's own words for a refusal (`{error: {message}}` or `{error: "…"}`), kept short. */
  const withDetail = (status: number, detail: string | undefined) =>
    status === 400 || status === 422
      ? new StruktError(
          'INVALID_INPUT',
          `${name} refused the request${detail ? `: ${detail.slice(0, 300)}` : '.'}`,
          {
            details: { status },
          },
        )
      : undefined;

  async function complete(request: SmallModelRequest): Promise<SmallModelResult> {
    const id = model();
    if (!id)
      throw new StruktError('UNAVAILABLE', `Choose a model for ${name} in Settings › AI › Small calls.`);
    const wantsJson = Boolean(request.schema);
    const viaSchema = wantsJson && !noSchema.has(id);
    const system =
      wantsJson && !viaSchema
        ? `${request.system}\n\nAnswer with JSON only, no other text, following this JSON Schema:\n${JSON.stringify(request.schema)}`
        : request.system;
    const body: Record<string, unknown> = {
      model: id,
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: request.prompt },
      ],
      [flavor.maxTokensField]: Math.max(request.maxTokens ?? 4000, MIN_ANSWER_TOKENS),
      stream: false,
      ...(viaSchema
        ? {
            response_format: {
              type: 'json_schema',
              json_schema: { name: 'answer', schema: request.schema },
            },
          }
        : {}),
    };
    let answer: { data: unknown; headers: Headers };
    try {
      answer = await call<unknown>('/chat/completions', { method: 'POST', body, record: false });
    } catch (error) {
      // An endpoint that doesn't take a JSON schema: ask in words, check the answer here.
      if (viaSchema && refused(error)) {
        noSchema.add(id);
        return complete(request);
      }
      throw error;
    }
    const parsed = Completion.safeParse(answer.data);
    if (!parsed.success)
      throw new StruktError('UNAVAILABLE', `${name} answered in a shape Strukt doesn't know.`);
    const r = parsed.data;
    const choice = r.choices[0]!;
    if (choice.message?.refusal)
      throw new StruktError('UNAVAILABLE', `${name} declined to write this. Edit the text yourself.`);
    let text = (choice.message?.content ?? '').trim();
    if (!text)
      throw new StruktError(
        'UNAVAILABLE',
        choice.finish_reason === 'length'
          ? `${name} ran out of room before it answered.`
          : `${name} sent an empty answer.`,
      );
    if (wantsJson) text = JSON.stringify(checkJson(text, request.schema!, name));
    const u = r.usage ?? {};
    const cached = u.prompt_tokens_details?.cached_tokens ?? 0;
    const rateLimit = flavor.rateLimitHeaders ? rateLimitFrom(answer.headers, flavor.id, id) : undefined;
    return {
      text,
      model: r.model || id,
      // Cached input counts once, as a cache read.
      usage: {
        input: Math.max(0, (u.prompt_tokens ?? 0) - cached),
        output: u.completion_tokens ?? 0,
        cacheRead: cached,
        cacheWrite: 0,
      },
      ...(rateLimit ? { rateLimit } : {}),
    };
  }

  return {
    id: flavor.id,
    displayName: name,
    get model() {
      return model();
    },
    service: flavor.id,
    get price() {
      if (local()) return FREE;
      const id = model();
      return id ? options.price?.(id, flavor.priceProvider) : undefined;
    },
    baseUrl,
    local,
    complete,
    ...(options.fallback ? { fallback: options.fallback } : {}),
    async listModels() {
      const { data } = await call<unknown>('/models', { method: 'GET', record: true });
      const parsed = ModelList.safeParse(data);
      if (!parsed.success)
        throw new StruktError('UNAVAILABLE', `${name} listed its models in a shape Strukt doesn't know.`);
      return [...new Set(parsed.data.data.map((m) => m.id))].sort((a, b) => a.localeCompare(b));
    },
  };
}

/**
 * Reads JSON from an answer, with or without a code fence around it, and checks it has what the
 * schema asks for at the top: an object with its required fields, each of the type named.
 */
export function checkJson(text: string, schema: Record<string, unknown>, name: string): unknown {
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(text.trim());
  let value: unknown;
  try {
    value = JSON.parse(fenced ? fenced[1]! : text);
  } catch {
    throw new StruktError('UNAVAILABLE', `${name}'s answer wasn't the JSON Strukt asked for.`);
  }
  const shape = topLevel(schema);
  const result = shape.safeParse(value);
  if (!result.success)
    throw new StruktError('UNAVAILABLE', `${name}'s answer is missing what Strukt asked for.`);
  return value;
}

const TYPE_CHECKS: Record<string, z.ZodType> = {
  string: z.string(),
  number: z.number(),
  integer: z.number().int(),
  boolean: z.boolean(),
  array: z.array(z.unknown()),
  object: z.record(z.string(), z.unknown()),
};

/** A zod check for a JSON Schema's top level: its type, required fields and their types. */
function topLevel(schema: Record<string, unknown>): z.ZodType {
  const type = typeof schema.type === 'string' ? schema.type : undefined;
  if (type !== 'object') return type && TYPE_CHECKS[type] ? TYPE_CHECKS[type] : z.unknown();
  const props = (schema.properties ?? {}) as Record<string, { type?: unknown }>;
  const required = Array.isArray(schema.required)
    ? (schema.required as unknown[]).filter((k) => typeof k === 'string')
    : [];
  const shape: Record<string, z.ZodType> = {};
  for (const key of required as string[]) {
    const t = props[key]?.type;
    shape[key] =
      typeof t === 'string' && TYPE_CHECKS[t] ? TYPE_CHECKS[t] : z.unknown().refine((v) => v !== undefined);
  }
  return z.looseObject(shape);
}

/** The endpoint refused the request itself (400 or 422), as one without schema support does. */
const refused = (error: unknown): boolean => {
  const status =
    error instanceof StruktError ? (error.details as { status?: number } | undefined)?.status : undefined;
  return status === 400 || status === 422;
};

/** OpenAI's duration format in its reset headers: `1s`, `6m0s`, `120ms`. */
export function durationMs(text: string | null): number | undefined {
  if (!text) return undefined;
  let total = 0;
  let matched = false;
  for (const m of text.matchAll(/(\d+(?:\.\d+)?)(ms|h|m|s)/g)) {
    matched = true;
    const n = Number(m[1]);
    total += m[2] === 'ms' ? n : m[2] === 's' ? n * 1000 : m[2] === 'm' ? n * 60_000 : n * 3_600_000;
  }
  return matched ? total : undefined;
}

/** The tightest of OpenAI's request and token limits from a response's headers. */
export function rateLimitFrom(
  headers: Pick<Headers, 'get'>,
  service: string,
  model: string,
  now = Date.now(),
): Omit<RateLimitReading, 'at'> | undefined {
  let best: Omit<RateLimitReading, 'at'> | undefined;
  for (const [kind, limit] of [
    ['tokens', 'tokens per minute'],
    ['requests', 'requests per minute'],
  ] as const) {
    const max = Number(headers.get(`x-ratelimit-limit-${kind}`));
    const left = Number(headers.get(`x-ratelimit-remaining-${kind}`));
    if (!Number.isFinite(max) || max <= 0 || !Number.isFinite(left)) continue;
    const used = Math.min(1, Math.max(0, 1 - left / max));
    if (best && best.used >= used) continue;
    const reset = durationMs(headers.get(`x-ratelimit-reset-${kind}`));
    best = {
      service,
      model,
      limit,
      used,
      source: 'API headers',
      ...(reset === undefined ? {} : { resetsAt: now + reset }),
    };
  }
  return best;
}
