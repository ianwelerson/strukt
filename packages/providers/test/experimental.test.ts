import { describe, expect, it } from 'vitest';
import { describeProviderContract } from '../src/contract';
import { checkExperimental, isExperimental, ProviderRegistry, syncExperimental } from '../src/index';
import { createFakeProvider, createSampleExperimentalAgent, SAMPLE_EXPERIMENTAL_ID } from '../src/testing';

// The sample meets the agent contract with fakes only (verified_mocks): what an experimental
// agent must pass before it can be offered at all.
describeProviderContract({
  kind: 'agent',
  name: 'Sample experimental agent',
  setup: () => ({ provider: createSampleExperimentalAgent().create(), cwd: '/tmp' }),
  options: { quick: 'hello', slow: 'work on it [slow]' },
});

const claude = () => createFakeProvider({ id: 'claude', displayName: 'Claude' });
const withClaude = () =>
  new ProviderRegistry().register(
    { kind: 'agent', id: 'claude', displayName: 'Claude', auth: 'none', tested: true },
    claude(),
  );

describe('experimental providers in the registry', () => {
  it('refuses one that is both experimental and tested', () => {
    const sample = createSampleExperimentalAgent();
    expect(() => withClaude().register({ ...sample.manifest, tested: true }, sample.create())).toThrow(
      /experimental, so it can't be marked tested/,
    );
    expect(() => checkExperimental({ ...sample, manifest: { ...sample.manifest, tested: true } })).toThrow();
    expect(() =>
      checkExperimental({ ...sample, manifest: { ...sample.manifest, stability: 'stable' } }),
    ).toThrow(/isn't marked experimental/);
    const { capabilities: _c, ...noCaps } = sample;
    expect(() => checkExperimental(noCaps)).toThrow(/capabilities/);
  });

  it('makes one the default only when you choose it, even when it is registered first', () => {
    const sample = createSampleExperimentalAgent();
    const registry = new ProviderRegistry().register(sample.manifest, sample.create());
    expect(registry.defaultId('agent')).toBeUndefined();
    registry.register(
      { kind: 'agent', id: 'claude', displayName: 'Claude', auth: 'none', tested: true },
      claude(),
    );
    expect(registry.defaultId('agent')).toBe('claude');
    expect(registry.experimental('agent', SAMPLE_EXPERIMENTAL_ID)).toBe(true);
    expect(registry.experimental('agent', 'claude')).toBe(false);
    expect(isExperimental(sample.manifest)).toBe(true);
    // Removing Claude leaves no default rather than the experimental one.
    registry.unregister('agent', 'claude');
    expect(registry.defaultId('agent')).toBeUndefined();
    // Your choice (ADR 0034, amended): with no Claude, the agent you picked is the default.
    registry.setDefault('agent', SAMPLE_EXPERIMENTAL_ID);
    expect(registry.defaultId('agent')).toBe(SAMPLE_EXPERIMENTAL_ID);
    // Turning it off moves the default off it.
    registry.unregister('agent', SAMPLE_EXPERIMENTAL_ID);
    expect(registry.defaultId('agent')).toBeUndefined();
  });

  it('builds and registers one only while its switch is on', () => {
    const sample = createSampleExperimentalAgent();
    const registry = withClaude();
    let on = false;
    expect(syncExperimental(registry, [sample], () => on)).toEqual({ added: [], removed: [] });
    // Off: nothing built, registered or listed.
    expect(sample.created).toHaveLength(0);
    expect(registry.find('agent', SAMPLE_EXPERIMENTAL_ID)).toBeUndefined();
    expect(registry.list('agent').map((m) => m.id)).toEqual(['claude']);

    on = true;
    expect(syncExperimental(registry, [sample], () => on)).toEqual({
      added: [SAMPLE_EXPERIMENTAL_ID],
      removed: [],
    });
    expect(sample.created).toHaveLength(1);
    expect(registry.list('agent').map((m) => m.id)).toEqual(['claude', SAMPLE_EXPERIMENTAL_ID]);
    // Again with the switch on: already there, not built twice.
    syncExperimental(registry, [sample], () => on);
    expect(sample.created).toHaveLength(1);
    expect(registry.defaultId('agent')).toBe('claude');

    on = false;
    expect(syncExperimental(registry, [sample], () => on)).toEqual({
      added: [],
      removed: [SAMPLE_EXPERIMENTAL_ID],
    });
    expect(registry.find('agent', SAMPLE_EXPERIMENTAL_ID)).toBeUndefined();
    // No session was ever started.
    expect(sample.created[0]!.started).toHaveLength(0);
  });

  it('leaves a stable provider of the same id alone', () => {
    const sample = createSampleExperimentalAgent({ id: 'claude' });
    const registry = withClaude();
    syncExperimental(registry, [sample], () => false);
    expect(registry.find('agent', 'claude')).toBeDefined();
  });
});
