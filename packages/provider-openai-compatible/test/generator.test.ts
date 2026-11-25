import { describeSmallModelContract } from '@strukt/providers/contract';
import { memorySecretStore, setNetworkWatch, type Fetch } from '@strukt/providers';
import { afterEach, describe, expect, it } from 'vitest';
import {
  checkJson,
  cleanBaseUrl,
  createTextGenerator,
  durationMs,
  GENERATOR_FLAVORS,
  generatorDefinitions,
  generatorKeySecret,
  isLocalUrl,
  type GeneratorConfig,
  type GeneratorId,
} from '../src/index';
import { startFakeServer, type FakeResponse } from '@strukt/providers/testing';
import { startFakeChat, type FakeChat } from '../src/testing';

const KEY = 'sk-test-0123456789abcdef';
const open: FakeChat[] = [];
afterEach(async () => {
  setNetworkWatch(undefined);
  await Promise.all(open.splice(0).map((s) => s.close()));
});

async function fake(options: Parameters<typeof startFakeChat>[0]) {
  const server = await startFakeChat(options);
  open.push(server);
  return server;
}

/** Sends a remote flavor's calls to the fake, so the provider still sees its real address. */
const redirect =
  (from: string, server: FakeChat): Fetch =>
  (url, init) =>
    fetch(url.replace(from, server.base), init);

/** A generator for a flavor against a fake: remote ones keep their own address. */
async function setup(
  id: GeneratorId,
  options: { key?: string | null; model?: string; server?: Parameters<typeof startFakeChat>[0] } = {},
) {
  const flavor = GENERATOR_FLAVORS[id];
  const remote = Boolean(flavor.baseUrl) && !isLocalUrl(flavor.baseUrl);
  const server = await fake({
    models: ['gpt-5-mini', 'openai/gpt-4o-mini', 'llama3.2:3b', 'qwen3-4b'],
    ...(remote ? { key: KEY } : {}),
    ...options.server,
  });
  const config: GeneratorConfig = {
    ...(remote ? {} : { baseUrl: server.base }),
    model: options.model ?? 'gpt-5-mini',
  };
  const secrets = memorySecretStore(
    options.key === null ? {} : { [generatorKeySecret(id)]: options.key ?? KEY },
  );
  const generator = createTextGenerator({
    flavor,
    secrets,
    config: () => config,
    price: (m) =>
      m === 'gpt-5-mini' || m === 'gpt-4o-mini'
        ? { input: 0.25, output: 2, cacheRead: 0.025, cacheWrite: 0.25 }
        : undefined,
    ...(remote ? { fetch: redirect(flavor.baseUrl, server) } : {}),
  });
  return { server, generator, config, secrets };
}

describe.each([
  ['OpenAI', 'openai', 'gpt-5-mini'],
  ['OpenRouter', 'openrouter', 'openai/gpt-4o-mini'],
  ['Ollama', 'ollama', 'llama3.2:3b'],
  ['LM Studio', 'lm-studio', 'qwen3-4b'],
  ['Other endpoint', 'openai-compatible', 'qwen3-4b'],
] as const)('%s', (_name, id, model) => {
  describeSmallModelContract(
    GENERATOR_FLAVORS[id].displayName,
    async () => {
      const s = await setup(id, { model });
      return { provider: s.generator };
    },
    GENERATOR_FLAVORS[id].needsKey
      ? {
          unauthenticated: async () => {
            const s = await setup(id, { model, key: null });
            return { provider: s.generator };
          },
        }
      : {},
  );

  it('lists models from the endpoint and answers JSON for a schema', async () => {
    const { generator, server } = await setup(id, { model });
    expect(await generator.listModels()).toContain(model);
    const schema = {
      type: 'object',
      properties: { title: { type: 'string' }, done: { type: 'boolean' } },
      required: ['title', 'done'],
    };
    const r = await generator.complete({ system: 'Name it.', prompt: 'A login fix', schema, maxTokens: 30 });
    expect(JSON.parse(r.text)).toEqual({ title: 'Fix the login page', done: true });
    const sent = server.chats().at(-1)!.body as Record<string, unknown>;
    expect(sent.response_format).toEqual({ type: 'json_schema', json_schema: { name: 'answer', schema } });
    // OpenAI's own API takes max_completion_tokens; the rest take max_tokens. Never under the floor.
    const field = GENERATOR_FLAVORS[id].maxTokensField;
    expect(sent[field]).toBe(1024);
    expect(sent[field === 'max_tokens' ? 'max_completion_tokens' : 'max_tokens']).toBeUndefined();
  });
});

describe('the text generator', () => {
  it('sends the key only in the Authorization header, and never in an error', async () => {
    const { server, generator } = await setup('openai');
    await generator.complete({ system: 's', prompt: 'p' });
    expect(server.chats()[0]!.headers.authorization).toBe(`Bearer ${KEY}`);
    expect(JSON.stringify(server.chats()[0]!.body)).not.toContain(KEY);
    const wrong = await setup('openai', { key: 'sk-wrong-0123456789' });
    const error = await wrong.generator.complete({ system: 's', prompt: 'p' }).catch((e: Error) => e);
    expect(error).toMatchObject({ code: 'UNAUTHORIZED' });
    expect((error as Error).message).toMatch(/didn't accept the key/);
    expect((error as Error).message).not.toContain('sk-wrong');
  });

  it('needs no key on this Mac, and counts nothing for it', async () => {
    const { server, generator } = await setup('ollama', { key: null, model: 'llama3.2:3b' });
    const r = await generator.complete({ system: 's', prompt: 'p' });
    expect(server.chats()[0]!.headers.authorization).toBeUndefined();
    expect(generator.local()).toBe(true);
    expect(generator.price).toEqual({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
    // Cached input counts once, as a cache read.
    expect(r.usage.cacheRead).toBe(2);
  });

  it('prices a remote model from the table, and has no price for one it does not know', async () => {
    const { generator, config } = await setup('openai');
    expect(generator.price).toMatchObject({ input: 0.25 });
    config.model = 'some-new-model';
    expect(generator.price).toBeUndefined();
  });

  it('asks in words and checks the answer when the endpoint takes no schema', async () => {
    const { server, generator } = await setup('ollama', {
      model: 'llama3.2:3b',
      server: { models: ['llama3.2:3b'], noSchema: true, errorShape: 'string' },
    });
    const schema = { type: 'object', properties: { title: { type: 'string' } }, required: ['title'] };
    const r = await generator.complete({ system: 'Name it.', prompt: 'x', schema });
    expect(JSON.parse(r.text)).toMatchObject({ title: 'Fix the login page' });
    const [first, second] = server.chats();
    expect((first!.body as { response_format?: unknown }).response_format).toBeDefined();
    expect((second!.body as { response_format?: unknown }).response_format).toBeUndefined();
    expect((second!.body as { messages: { content: string }[] }).messages[0]!.content).toMatch(/JSON Schema/);
    // It remembers: the next call asks in words straight away.
    await generator.complete({ system: 'Name it.', prompt: 'y', schema });
    expect(server.chats()).toHaveLength(3);
    expect((server.chats()[2]!.body as { response_format?: unknown }).response_format).toBeUndefined();
  });

  it('refuses an answer that is not the JSON asked for', async () => {
    const { generator } = await setup('lm-studio', {
      model: 'qwen3-4b',
      server: { models: ['qwen3-4b'], answer: () => 'Sure! Here is a title: Login' },
    });
    await expect(
      generator.complete({
        system: 's',
        prompt: 'p',
        schema: { type: 'object', properties: { title: { type: 'string' } }, required: ['title'] },
      }),
    ).rejects.toMatchObject({ code: 'UNAVAILABLE', message: expect.stringMatching(/wasn't the JSON/) });
  });

  it('says plainly when nothing answers on this Mac, even offline', async () => {
    // Offline mode never stops a model on this Mac.
    setNetworkWatch({ offline: () => true, report: () => {} });
    const generator = createTextGenerator({
      flavor: GENERATOR_FLAVORS.ollama,
      secrets: memorySecretStore(),
      config: () => ({ baseUrl: 'http://127.0.0.1:9/v1', model: 'llama3.2:3b' }),
    });
    await expect(generator.complete({ system: 's', prompt: 'p' })).rejects.toMatchObject({
      code: 'UNAVAILABLE',
      message: expect.stringMatching(/Ollama isn't answering at http:\/\/127\.0\.0\.1:9\/v1/),
    });
  });

  it('asks for a model and an address before it calls', async () => {
    const none = createTextGenerator({
      flavor: GENERATOR_FLAVORS['openai-compatible'],
      secrets: memorySecretStore(),
      config: () => ({ model: 'x' }),
    });
    await expect(none.complete({ system: 's', prompt: 'p' })).rejects.toThrow(/has no address yet/);
    const { generator, config } = await setup('lm-studio', { model: 'qwen3-4b' });
    config.model = '';
    await expect(generator.complete({ system: 's', prompt: 'p' })).rejects.toThrow(/Choose a model/);
  });

  it('reads OpenAI rate limits from the headers', async () => {
    const { generator } = await setup('openai', {
      server: { models: ['gpt-5-mini'], key: KEY, rateLimit: true },
    });
    const r = await generator.complete({ system: 's', prompt: 'p' });
    expect(r.rateLimit).toMatchObject({ service: 'openai', limit: 'tokens per minute', used: 0.75 });
    expect(durationMs('6m0s')).toBe(360_000);
    expect(durationMs('120ms')).toBe(120);
    expect(durationMs('1.5s')).toBe(1500);
    expect(durationMs(null)).toBeUndefined();
  });

  it('names a missing model in the endpoint’s own words', async () => {
    const { generator, config } = await setup('ollama', {
      model: 'llama3.2:3b',
      server: { models: ['llama3.2:3b'], errorShape: 'string' },
    });
    config.model = 'mistral';
    await expect(generator.complete({ system: 's', prompt: 'p' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
      message: "Ollama: model 'mistral' not found",
    });
  });
});

describe('checking JSON answers', () => {
  const schema = {
    type: 'object',
    properties: { title: { type: 'string' }, n: { type: 'integer' } },
    required: ['title', 'n'],
  };
  it('takes fenced JSON and checks required fields and their types', () => {
    expect(checkJson('```json\n{"title":"a","n":2}\n```', schema, 'X')).toEqual({ title: 'a', n: 2 });
    expect(() => checkJson('{"title":"a"}', schema, 'X')).toThrow(/missing/);
    expect(() => checkJson('{"title":"a","n":"2"}', schema, 'X')).toThrow(/missing/);
    expect(() => checkJson('nope', schema, 'X')).toThrow(/wasn't the JSON/);
  });
});

describe('addresses', () => {
  it('takes https, and plain http only on this Mac', () => {
    expect(cleanBaseUrl('https://llm.example.com/v1/')).toBe('https://llm.example.com/v1');
    expect(cleanBaseUrl('http://localhost:8080/v1')).toBe('http://localhost:8080/v1');
    expect(cleanBaseUrl('http://10.0.0.2:11434/v1')).toBeNull();
    expect(cleanBaseUrl('https://user:pw@example.com/v1')).toBeNull();
    expect(cleanBaseUrl('https://example.com/v1?key=1')).toBeNull();
    expect(cleanBaseUrl('file:///etc')).toBeNull();
    expect(isLocalUrl('http://[::1]:1234/v1')).toBe(true);
  });
});

describe('as experimental integrations', () => {
  it('are experimental, never tested, and build nothing until asked', () => {
    const defs = generatorDefinitions({ secrets: memorySecretStore(), config: () => ({}) });
    expect(defs.map((d) => d.manifest.id)).toEqual([
      'openai',
      'openrouter',
      'ollama',
      'lm-studio',
      'openai-compatible',
    ]);
    for (const d of defs) {
      expect(d.manifest).toMatchObject({ kind: 'small_model', stability: 'experimental', tested: false });
      // A text generator of its own: no agent.
      expect(d.manifest.agent).toBeUndefined();
    }
    expect(defs.find((d) => d.manifest.id === 'openai')!.manifest.secret).toBe('generator.openai.apiKey');
    expect(defs.find((d) => d.manifest.id === 'ollama')!.manifest.secret).toBeUndefined();
  });
});

describe('limits, credit and redirects', () => {
  const closers: (() => Promise<void>)[] = [];
  afterEach(async () => {
    await Promise.all(closers.splice(0).map((c) => c()));
  });
  /** OpenAI's flavor against a fake that answers every chat call with `answer`. */
  async function openai(answer: FakeResponse) {
    const server = await startFakeServer(() => answer);
    closers.push(() => server.close());
    const flavor = GENERATOR_FLAVORS.openai;
    const generator = createTextGenerator({
      flavor,
      secrets: memorySecretStore({ [generatorKeySecret('openai')]: KEY }),
      config: () => ({ model: 'gpt-5-mini' }),
      price: () => undefined,
      fetch: (url, init) => fetch(url.replace(flavor.baseUrl, `${server.url}/v1`), init),
    });
    return { server, generator };
  }

  it('says how long a 429 asks to wait', async () => {
    const { generator } = await openai({
      status: 429,
      headers: { 'retry-after': '20', 'x-ratelimit-reset-requests': '20s' },
      body: {
        error: { message: 'Rate limit reached for requests', type: 'requests', code: 'rate_limit_exceeded' },
      },
    });
    await expect(generator.complete({ system: 's', prompt: 'p' })).rejects.toMatchObject({
      code: 'UNAVAILABLE',
      message: 'OpenAI is asking Strukt to slow down. Try again in about 20 seconds.',
      details: { rateLimited: true, retryAfterMs: 20_000 },
    });
  });

  it('says the account is out of credit, not to slow down', async () => {
    const { generator } = await openai({
      status: 429,
      body: {
        error: {
          message: 'You exceeded your current quota.',
          type: 'insufficient_quota',
          code: 'insufficient_quota',
        },
      },
    });
    await expect(generator.complete({ system: 's', prompt: 'p' })).rejects.toMatchObject({
      code: 'UNAVAILABLE',
      message:
        'OpenAI says the account is out of credit. Add credit or raise its limit there, then try again.',
    });
  });

  it('never follows a redirect with the key', async () => {
    const elsewhere = await startFakeServer(() => ({ body: {} }));
    closers.push(() => elsewhere.close());
    const { generator } = await openai({
      status: 302,
      headers: { location: `${elsewhere.url}/v1/chat/completions` },
    });
    await expect(generator.complete({ system: 's', prompt: 'p' })).rejects.toMatchObject({
      message: expect.stringMatching(/sent Strukt to another address/),
    });
    expect(elsewhere.requests).toHaveLength(0);
  });
});
