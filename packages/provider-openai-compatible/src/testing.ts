/**
 * A fake chat completions server on 127.0.0.1, in the shapes the real endpoints answer with:
 * OpenAI's (rate-limit headers, cached tokens), OpenRouter's (maker/model ids), Ollama's (its own
 * error shape, no schema support in older versions) and LM Studio's. Nothing leaves the Mac.
 */
import {
  startFakeServer,
  type FakeRequest,
  type FakeResponse,
  type FakeServer,
} from '@strukt/providers/testing';

export interface FakeChatOptions {
  models: string[];
  /** The key it accepts. Undefined: no key needed (a server on this Mac). */
  key?: string;
  /** Refuses `response_format` the way an endpoint without schema support does. */
  noSchema?: boolean;
  /** OpenAI's rate-limit headers. */
  rateLimit?: boolean;
  /** Its error shape: `{error: {message}}` (OpenAI, OpenRouter, LM Studio) or `{error: "…"}` (Ollama). */
  errorShape?: 'object' | 'string';
  /** The answer's text, from the request. */
  answer?: (req: FakeRequest) => string;
}

export interface FakeChat extends FakeServer {
  /** The base URL with `/v1`. */
  base: string;
  chats: () => FakeRequest[];
}

export async function startFakeChat(options: FakeChatOptions): Promise<FakeChat> {
  const fail = (status: number, message: string) => ({
    status,
    body:
      options.errorShape === 'string'
        ? { error: message }
        : { error: { message, type: 'invalid_request_error' } },
  });
  const server = await startFakeServer((req): FakeResponse => {
    if (options.key !== undefined && req.headers.authorization !== `Bearer ${options.key}`)
      return fail(401, 'Incorrect API key provided.');
    if (req.method === 'GET' && req.path === '/v1/models')
      return {
        body: {
          object: 'list',
          data: options.models.map((id) => ({ id, object: 'model', owned_by: 'library' })),
        },
      };
    if (req.method === 'POST' && req.path === '/v1/chat/completions') {
      const body = req.body as {
        model: string;
        messages: { role: string; content: string }[];
        response_format?: { type: string; json_schema?: { schema: unknown } };
      };
      if (!options.models.includes(body.model)) return fail(404, `model '${body.model}' not found`);
      if (body.response_format && options.noSchema)
        return fail(400, "Unsupported parameter: 'response_format'.");
      const system = body.messages[0]?.content ?? '';
      const asked = body.response_format?.json_schema?.schema ?? schemaInWords(system);
      const text = options.answer ? options.answer(req) : asked ? JSON.stringify(answerFor(asked)) : 'ready';
      const prompt = body.messages.map((m) => m.content).join(' ');
      const limits: Record<string, string> = options.rateLimit
        ? {
            'x-ratelimit-limit-requests': '500',
            'x-ratelimit-remaining-requests': '499',
            'x-ratelimit-reset-requests': '120ms',
            'x-ratelimit-limit-tokens': '200000',
            'x-ratelimit-remaining-tokens': '50000',
            'x-ratelimit-reset-tokens': '6m0s',
          }
        : {};
      return {
        headers: limits,
        body: {
          id: 'chatcmpl-1',
          object: 'chat.completion',
          created: 1,
          model: body.model,
          choices: [{ index: 0, message: { role: 'assistant', content: text }, finish_reason: 'stop' }],
          usage: {
            prompt_tokens: Math.ceil(prompt.length / 4),
            completion_tokens: Math.ceil(text.length / 4),
            total_tokens: Math.ceil((prompt.length + text.length) / 4),
            prompt_tokens_details: { cached_tokens: 2 },
          },
        },
      };
    }
    return { status: 404, body: { error: '404 page not found' } };
  });
  return {
    ...server,
    base: `${server.url}/v1`,
    chats: () => server.requests.filter((r) => r.path === '/v1/chat/completions'),
  };
}

/** The JSON Schema a request asked for in words, after "JSON Schema:". */
function schemaInWords(system: string): unknown {
  const at = system.indexOf('JSON Schema:');
  if (at < 0) return undefined;
  try {
    return JSON.parse(system.slice(at + 'JSON Schema:'.length).trim());
  } catch {
    return undefined;
  }
}

/** An answer that fits a schema's required fields: a title, a word, a yes. */
function answerFor(schema: unknown): Record<string, unknown> {
  const s = schema as { properties?: Record<string, { type?: string }>; required?: string[] };
  const out: Record<string, unknown> = {};
  for (const key of s.required ?? Object.keys(s.properties ?? {})) {
    const type = s.properties?.[key]?.type;
    out[key] =
      type === 'boolean'
        ? true
        : type === 'number' || type === 'integer'
          ? 1
          : key === 'title'
            ? 'Fix the login page'
            : 'ready';
  }
  return out;
}
