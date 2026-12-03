import { openDatabase, type Database } from '@strukt/db';
import { ProviderRegistry, type ExperimentalProvider } from '@strukt/providers';
import {
  createFakeCodeHost,
  createFakeProvider,
  createFakeSmallModel,
  createSampleExperimentalAgent,
  SAMPLE_EXPERIMENTAL_ID,
} from '@strukt/providers/testing';
import { afterEach, describe, expect, it } from 'vitest';
import { createCore, type Core } from '../src/index';

let database: Database;
let core: Core;
afterEach(async () => {
  await core.shutdown();
  database.close();
});

function setup(capabilities: Parameters<typeof createSampleExperimentalAgent>[0] = {}) {
  database = openDatabase({ file: ':memory:' });
  const small = createFakeSmallModel();
  const registry = new ProviderRegistry()
    .register(
      { kind: 'agent', id: 'claude', displayName: 'Claude', auth: 'none', tested: true },
      createFakeProvider({ id: 'claude', displayName: 'Claude' }),
    )
    .register({ kind: 'small_model', id: small.id, displayName: 'Small', auth: 'none', tested: true }, small);
  const sample = createSampleExperimentalAgent(capabilities);
  core = createCore(database, { providers: registry, ai: { registry }, experimental: [sample] });
  const project = core.projects.create({ repoPath: '/code/web', name: 'web' });
  const space = core.spaces.create({ projectId: project.id, title: 'Pricing', branch: 'b', base: 'main' });
  return { registry, sample, small, spaceId: space.id };
}

describe('experimental integrations', () => {
  it('are off by default: nothing built, registered or offered', () => {
    const { registry, sample } = setup();
    expect(core.settings.get()['experimental.integrations']).toBe(false);
    expect(sample.created).toHaveLength(0);
    expect(registry.find('agent', SAMPLE_EXPERIMENTAL_ID)).toBeUndefined();
    expect(core.ai.providers().map((p) => p.id)).toEqual(['claude']);
    // Connections lists only the stable ones; the card lives in its own section.
    expect(core.integrations.list().map((i) => i.id)).not.toContain(SAMPLE_EXPERIMENTAL_ID);
    expect(core.experimental.list()).toEqual({
      enabled: false,
      integrations: [
        {
          id: SAMPLE_EXPERIMENTAL_ID,
          kind: 'agent',
          displayName: 'Sample agent',
          description: 'A scripted agent for trying experimental integrations',
          on: false,
          gaps: [
            'No sandbox: can’t run in spaces',
            'Usage is estimated',
            'No MCP servers',
            'No skills',
            'Can’t fork a chat',
          ],
          places: { space: false, home: true, review: true },
          runsIn: 'Home and read-only reviews',
          local: null,
          connection: null,
          address: null,
          takesKey: false,
        },
      ],
    });
  });

  it('turns one on only after you confirm, and keeps Claude the default and small calls on Claude until you choose', () => {
    const { registry, sample, small, spaceId } = setup();
    expect(() => core.experimental.set({ providerId: SAMPLE_EXPERIMENTAL_ID, on: true })).toThrow(
      /Confirm first/,
    );
    expect(sample.created).toHaveLength(0);
    expect(() => core.experimental.set({ providerId: 'nope', on: true, confirmed: true })).toThrow(
      /no experimental/,
    );

    const state = core.experimental.set({ providerId: SAMPLE_EXPERIMENTAL_ID, on: true, confirmed: true });
    expect(state.enabled).toBe(true);
    expect(state.integrations[0]!.on).toBe(true);
    expect(sample.created).toHaveLength(1);
    expect(registry.defaultId('agent')).toBe('claude');
    expect(registry.get('small_model')).toBe(small);
    expect(core.integrations.list().map((i) => i.id)).not.toContain(SAMPLE_EXPERIMENTAL_ID);
    // The picker lists it, marked, and says why it can't run in a space.
    expect(core.ai.providers()).toEqual([
      { id: 'claude', label: 'Claude', default: true, experimental: false, unavailable: null, gaps: [] },
      {
        id: SAMPLE_EXPERIMENTAL_ID,
        label: 'Sample agent (experimental)',
        default: false,
        experimental: true,
        unavailable: "It has no sandbox, so it can't run in spaces.",
        gaps: [],
      },
    ]);
    return expect(core.ai.setProvider({ spaceId, provider: SAMPLE_EXPERIMENTAL_ID })).rejects.toThrow(
      /Sample agent: It has no sandbox/,
    );
  });

  it('runs one only where it is safe, and Claude everywhere else', () => {
    setup();
    core.experimental.set({ providerId: SAMPLE_EXPERIMENTAL_ID, on: true, confirmed: true });
    // Even as the app's default provider, a space falls back to Claude.
    core.settings.set({ key: 'ai.provider', value: SAMPLE_EXPERIMENTAL_ID });
    expect(core.ai.runtime.providerFor(SAMPLE_EXPERIMENTAL_ID).id).toBe('claude');
    expect(core.ai.runtime.providerFor(SAMPLE_EXPERIMENTAL_ID, 'space').id).toBe('claude');
    expect(core.ai.runtime.providerFor(SAMPLE_EXPERIMENTAL_ID, 'home').id).toBe(SAMPLE_EXPERIMENTAL_ID);
    expect(core.ai.runtime.providerFor(SAMPLE_EXPERIMENTAL_ID, 'review').id).toBe(SAMPLE_EXPERIMENTAL_ID);
  });

  it('lets you make one the default, and small calls follow it (ADR 0034, amended)', () => {
    const { registry, small } = setup({ capabilities: { sandbox: true } });
    // Its own small model, registered for it.
    const own = { ...createFakeSmallModel(), id: 'sample-small' };
    registry.register(
      {
        kind: 'small_model',
        id: 'sample-small',
        displayName: 'Sample small',
        agent: SAMPLE_EXPERIMENTAL_ID,
        auth: 'none',
        tested: false,
      },
      own,
    );
    core.experimental.set({ providerId: SAMPLE_EXPERIMENTAL_ID, on: true, confirmed: true });
    // On is not chosen: Claude stays first.
    expect(registry.defaultId('agent')).toBe('claude');
    expect(registry.get('small_model')).toBe(small);
    // You chose it: it is the default, and small calls use its own small model.
    core.settings.set({ key: 'ai.provider', value: SAMPLE_EXPERIMENTAL_ID });
    expect(registry.defaultId('agent')).toBe(SAMPLE_EXPERIMENTAL_ID);
    expect(registry.get('small_model')).toBe(own);
    expect(core.ai.runtime.providerFor(null, 'space').id).toBe(SAMPLE_EXPERIMENTAL_ID);
    // Back to Claude: both follow.
    core.settings.set({ key: 'ai.provider', value: 'claude' });
    expect(registry.defaultId('agent')).toBe('claude');
    expect(registry.get('small_model')).toBe(small);
    // Turned off while chosen: Claude again.
    core.settings.set({ key: 'ai.provider', value: SAMPLE_EXPERIMENTAL_ID });
    core.experimental.set({ providerId: SAMPLE_EXPERIMENTAL_ID, on: false });
    expect(registry.defaultId('agent')).toBe('claude');
    expect(registry.get('small_model')).toBe(small);
  });

  it('runs Claude where your chosen default can’t run', () => {
    setup();
    core.experimental.set({ providerId: SAMPLE_EXPERIMENTAL_ID, on: true, confirmed: true });
    core.settings.set({ key: 'ai.provider', value: SAMPLE_EXPERIMENTAL_ID });
    expect(core.ai.runtime.providerFor(null, 'space').id).toBe('claude');
    expect(core.ai.runtime.providerFor(null, 'home').id).toBe(SAMPLE_EXPERIMENTAL_ID);
  });

  it('can run in a space when it has a sandbox and asks before every tool', async () => {
    const { spaceId } = setup({ capabilities: { sandbox: true } });
    core.experimental.set({ providerId: SAMPLE_EXPERIMENTAL_ID, on: true, confirmed: true });
    expect(core.ai.providers()[1]!.unavailable).toBeNull();
    expect(core.ai.runtime.providerFor(SAMPLE_EXPERIMENTAL_ID).id).toBe(SAMPLE_EXPERIMENTAL_ID);
    await expect(core.ai.setProvider({ spaceId, provider: SAMPLE_EXPERIMENTAL_ID })).resolves.toMatchObject({
      provider: SAMPLE_EXPERIMENTAL_ID,
    });
  });

  it('turns every one off with the master switch, so turning it on again starts nothing', () => {
    const { registry, sample } = setup();
    core.experimental.set({ providerId: SAMPLE_EXPERIMENTAL_ID, on: true, confirmed: true });
    core.experimental.set({ on: false });
    expect(registry.find('agent', SAMPLE_EXPERIMENTAL_ID)).toBeUndefined();
    expect(core.settings.get()['experimental.providers']).toEqual({});
    core.experimental.set({ on: true });
    expect(registry.find('agent', SAMPLE_EXPERIMENTAL_ID)).toBeUndefined();
    expect(sample.created).toHaveLength(1);
  });

  it('follows the settings however they change', () => {
    const { registry } = setup();
    core.settings.set({ key: 'experimental.providers', value: { [SAMPLE_EXPERIMENTAL_ID]: true } });
    expect(registry.find('agent', SAMPLE_EXPERIMENTAL_ID)).toBeUndefined();
    core.settings.set({ key: 'experimental.integrations', value: true });
    expect(registry.find('agent', SAMPLE_EXPERIMENTAL_ID)).toBeDefined();
    // Off through settings too clears the switches.
    core.settings.set({ key: 'experimental.integrations', value: false });
    expect(registry.find('agent', SAMPLE_EXPERIMENTAL_ID)).toBeUndefined();
    expect(core.settings.get()['experimental.providers']).toEqual({});
    // Turning one off alone removes it.
    core.experimental.set({ providerId: SAMPLE_EXPERIMENTAL_ID, on: true, confirmed: true });
    core.experimental.set({ providerId: SAMPLE_EXPERIMENTAL_ID, on: false });
    expect(registry.find('agent', SAMPLE_EXPERIMENTAL_ID)).toBeUndefined();
    expect(core.settings.get()['experimental.integrations']).toBe(true);
  });

  it('shows a code host’s gaps, its address and whether you connected it', async () => {
    database = openDatabase({ file: ':memory:' });
    const registry = new ProviderRegistry().register(
      { kind: 'agent', id: 'claude', displayName: 'Claude', auth: 'none', tested: true },
      createFakeProvider({ id: 'claude', displayName: 'Claude' }),
    );
    let built = 0;
    const host: ExperimentalProvider<'code_host'> = {
      manifest: {
        kind: 'code_host',
        id: 'fake-host',
        displayName: 'Fake host',
        auth: 'none',
        authMethods: ['none'],
        tested: false,
        stability: 'experimental',
      },
      gaps: ['Doesn’t create repos'],
      addressSetting: 'gitlab.url',
      create: () => {
        built++;
        return { ...createFakeCodeHost(), id: 'fake-host' };
      },
    };
    core = createCore(database, { providers: registry, ai: { registry }, experimental: [host] });
    const card = () => core.experimental.list().integrations[0]!;
    expect(card()).toMatchObject({
      kind: 'code_host',
      gaps: ['Doesn’t create repos'],
      connection: null,
      address: { setting: 'gitlab.url', value: 'https://gitlab.com' },
      places: null,
    });
    expect(built).toBe(0);
    core.experimental.set({ providerId: 'fake-host', on: true, confirmed: true });
    expect(card().connection).toMatchObject({ state: 'not_connected' });
    await core.integrations.connect({ providerId: 'fake-host', method: 'none' });
    expect(card().connection).toMatchObject({ state: 'connected' });
    // Still its own section: never counted with the built-in connections.
    expect(core.integrations.list().map((i) => i.id)).not.toContain('fake-host');
    expect(() => core.settings.set({ key: 'gitlab.url', value: 'http://gitlab.example.com' })).toThrow();
    core.settings.set({ key: 'gitlab.url', value: 'https://code.example.com/gitlab' });
    expect(card().address?.value).toBe('https://code.example.com/gitlab');
  });
});
