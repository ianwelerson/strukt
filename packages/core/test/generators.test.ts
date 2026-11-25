import { openDatabase, type Database } from '@strukt/db';
import {
  memorySecretStore,
  ProviderRegistry,
  type ExperimentalProvider,
  type SmallModelProvider,
} from '@strukt/providers';
import { createFakeProvider, createFakeSmallModel } from '@strukt/providers/testing';
import { CallInterruptedError } from '@strukt/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { completeTracked, createCore, type Core } from '../src/index';

let database: Database;
let core: Core;
afterEach(async () => {
  await core.shutdown();
  database.close();
});

/** A text generator as an experimental definition, failing while `failing.on` is set. */
function generator(id: string, fallback: () => SmallModelProvider | undefined) {
  const failing = { on: false as boolean | Error };
  const created: SmallModelProvider[] = [];
  const def: ExperimentalProvider<'small_model'> = {
    manifest: {
      kind: 'small_model',
      id,
      displayName: id === 'ollama' ? 'Ollama' : 'OpenAI',
      auth: id === 'ollama' ? 'none' : 'api_key',
      ...(id === 'ollama' ? {} : { secret: `generator.${id}.apiKey` }),
      tested: false,
      stability: 'experimental',
      settings: {
        type: 'object',
        properties: {
          baseUrl: {
            type: 'string',
            title: 'Address',
            default: id === 'ollama' ? 'http://127.0.0.1:11434/v1' : 'https://api.openai.com/v1',
          },
        },
      },
    },
    create() {
      const inner = createFakeSmallModel(() => `${id} answer`);
      const provider: SmallModelProvider = {
        id,
        displayName: def.manifest.displayName,
        model: `${id}-model`,
        service: id,
        price:
          id === 'ollama'
            ? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
            : { input: 1, output: 2, cacheRead: 0.1, cacheWrite: 1 },
        async complete(request) {
          if (failing.on)
            throw failing.on instanceof Error ? failing.on : new Error(`${id} isn't answering.`);
          const r = await inner.complete(request);
          return { ...r, model: `${id}-model` };
        },
        listModels: async () => [`${id}-model`, `${id}-other`],
        fallback,
      };
      created.push(provider);
      return provider;
    },
  };
  return { def, failing, created };
}

function setup() {
  database = openDatabase({ file: ':memory:' });
  const claudeSmall = createFakeSmallModel(() => 'claude answer');
  const registry = new ProviderRegistry()
    .register(
      { kind: 'agent', id: 'claude', displayName: 'Claude', auth: 'none', tested: true },
      createFakeProvider({ id: 'claude', displayName: 'Claude' }),
    )
    .register(
      {
        kind: 'small_model',
        id: claudeSmall.id,
        displayName: 'Claude Haiku',
        agent: 'claude',
        auth: 'none',
        tested: true,
      },
      claudeSmall,
    );
  const toClaude = () => registry.find('small_model', claudeSmall.id);
  const openai = generator('openai', toClaude);
  const ollama = generator('ollama', toClaude);
  const secrets = memorySecretStore();
  core = createCore(database, {
    providers: registry,
    ai: { registry },
    secrets,
    experimental: [openai.def, ollama.def],
    priceTable: {
      lookup: (m) =>
        m === 'openai-model' ? { input: 1, output: 2, cacheRead: 0.1, cacheWrite: 1 } : undefined,
      info: () => ({ source: 'bundled', fetchedAt: null }),
    },
  });
  const on = (id: string) => core.experimental.set({ providerId: id, on: true, confirmed: true });
  return { registry, claudeSmall, openai, ollama, secrets, on };
}

describe('text generators for small calls', () => {
  it('stay off and uncalled until turned on, and small calls stay on Claude', async () => {
    const { registry, openai, ollama, claudeSmall } = setup();
    expect(openai.created).toHaveLength(0);
    expect(ollama.created).toHaveLength(0);
    expect(registry.defaultId('small_model')).toBe(claudeSmall.id);
    const state = await core.generators.list();
    expect(state.inUse).toBe(claudeSmall.id);
    expect(state.generators.map((g) => [g.id, g.on, g.needsKey, g.local])).toEqual([
      ['openai', false, true, false],
      ['ollama', false, false, true],
    ]);
    // Choosing one that is off changes nothing.
    core.settings.set({ key: 'ai.smallCalls', value: 'ollama' });
    expect(registry.defaultId('small_model')).toBe(claudeSmall.id);
    await expect(core.generators.models({ id: 'ollama' })).rejects.toThrow(/is off/);
  });

  it('takes the generator you choose while it is on, and Claude again when it goes off', async () => {
    const { registry, on, claudeSmall, ollama } = setup();
    on('ollama');
    // Turning it on doesn't make it the small model: Claude is the default agent.
    expect(registry.defaultId('small_model')).toBe(claudeSmall.id);
    expect((await core.generators.models({ id: 'ollama' })).models).toEqual(['ollama-model', 'ollama-other']);
    const view = await core.generators.configure({ id: 'ollama', model: 'ollama-model', use: true });
    expect(view).toMatchObject({ chosen: true, inUse: true, model: 'ollama-model', local: true });
    expect(registry.defaultId('small_model')).toBe('ollama');
    expect(ollama.created).toHaveLength(1);
    core.experimental.set({ providerId: 'ollama', on: false });
    expect(registry.defaultId('small_model')).toBe(claudeSmall.id);
    core.settings.set({ key: 'ai.smallCalls', value: '' });
    on('ollama');
    expect(registry.defaultId('small_model')).toBe(claudeSmall.id);
  });

  it('saves the key in the Keychain only, checks addresses and forgets the key', async () => {
    const { secrets, on } = setup();
    on('openai');
    const view = await core.generators.configure({ id: 'openai', key: 'sk-test-0123456789' });
    expect(view).toMatchObject({ hasKey: true, price: { input: 1 } });
    expect(await secrets.get('generator.openai.apiKey')).toBe('sk-test-0123456789');
    expect(JSON.stringify(core.settings.get()['ai.generators'])).not.toContain('sk-test');
    await expect(core.generators.configure({ id: 'ollama', key: 'abcdefgh123' })).rejects.toThrow(
      /takes no key/,
    );
    await expect(core.generators.configure({ id: 'openai', baseUrl: 'http://10.0.0.2/v1' })).rejects.toThrow(
      /plain http only on this Mac/,
    );
    const moved = await core.generators.configure({ id: 'openai', baseUrl: 'http://localhost:4000/v1/' });
    expect(moved).toMatchObject({ baseUrl: 'http://localhost:4000/v1', local: true });
    expect((await core.generators.configure({ id: 'openai', forgetKey: true, baseUrl: '' })).hasKey).toBe(
      false,
    );
    await expect(core.generators.configure({ id: 'nope' })).rejects.toThrow(/no text generator/);
  });

  it('hands a failed call to Claude, and Activity shows both', async () => {
    const { registry, on, ollama, claudeSmall } = setup();
    on('ollama');
    await core.generators.configure({ id: 'ollama', model: 'ollama-model', use: true });
    const small = registry.find('small_model')!;
    const meta = { name: 'handover', spaceId: null };

    const ok = await completeTracked(small, { system: 's', prompt: 'p' }, core.calls, meta);
    expect(ok.text).toBe('ollama answer');

    ollama.failing.on = true;
    const handed = await completeTracked(small, { system: 's', prompt: 'p' }, core.calls, meta);
    expect(handed.text).toBe('claude answer');
    const rows = core.calls.list({ kinds: ['model'] });
    expect(rows.map((r) => [r.service, r.name, r.outcome])).toEqual(
      expect.arrayContaining([
        ['ollama', 'handover', 'ok'],
        ['ollama', 'handover', 'error'],
        [claudeSmall.service ?? claudeSmall.id, 'handover, after Ollama failed', 'ok'],
      ]),
    );

    // A cut call (the Mac slept) goes nowhere else.
    ollama.failing.on = new CallInterruptedError('sleep');
    await expect(completeTracked(small, { system: 's', prompt: 'p' }, core.calls, meta)).rejects.toThrow();
    expect(claudeSmall.requests).toHaveLength(1);

    // With no Claude to hand it to, the generator's own error stands.
    registry.unregister('small_model', claudeSmall.id);
    ollama.failing.on = true;
    await expect(completeTracked(small, { system: 's', prompt: 'p' }, core.calls, meta)).rejects.toThrow(
      /ollama isn't answering/,
    );
  });

  it('counts a model on this Mac as free, prices a remote one from the table and leaves the rest unpriced', async () => {
    const { registry, on } = setup();
    on('ollama');
    on('openai');
    for (const id of ['ollama', 'openai']) {
      await core.generators.configure({ id, model: `${id}-model`, use: true });
      await completeTracked(registry.find('small_model')!, { system: 's', prompt: 'p' }, core.calls, {
        name: 'title',
      });
    }
    // A model the price table doesn't know.
    core.calls.start({ kind: 'model', service: 'openai', name: 'title', model: 'mystery' }).end({
      outcome: 'ok',
      usage: { mystery: { input: 100, output: 10, cacheRead: 0, cacheWrite: 0 } },
      costUsd: 0,
    });
    const report = await core.usage.report({ period: 'today' });
    const byModel = Object.fromEntries(report.byModel.map((m) => [m.model, m]));
    expect(byModel['ollama-model']!.price).toEqual({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
    expect(byModel['openai-model']!.price).toMatchObject({ input: 1, output: 2 });
    expect(byModel['openai-model']!.costUsd).toBeGreaterThan(0);
    expect(byModel['mystery']).toMatchObject({ price: null, costUsd: 0, tokens: 110 });
  });
});
