import { describe, expect, it } from 'vitest';
import { describeCodeHostContract, describeProviderContract, describeTrackerContract } from '../src/contract';
import {
  firstOf,
  isKeychainError,
  KeychainError,
  keyPrefix,
  memorySecrets,
  memorySecretStore,
  normalizeStatus,
  ProviderRegistry,
  splitRemote,
} from '../src/index';
import { createFakeCodeHost, createFakeTracker, type FakeTrackerItem } from '../src/testing';

const ITEMS: FakeTrackerItem[] = [
  { key: 'HBR-12', title: 'Rate limit the export', status: 'st-todo', estimate: 3, labels: ['api'] },
  { key: 'HBR-14', title: 'CSV export', status: 'st-progress', blockedBy: ['HBR-12'] },
];

describeTrackerContract('FakeTracker', () => ({ provider: createFakeTracker({ items: ITEMS }) }), {
  key: 'HBR-12',
  moveTo: 'st-progress',
});

// A second tracker with its own id, keys and statuses passes the same suite.
describeTrackerContract(
  'A second fake tracker',
  () => ({
    provider: createFakeTracker({
      id: 'other',
      displayName: 'Other tracker',
      statuses: [
        { id: 'open', name: 'Open', type: 'todo' },
        { id: 'doing', name: 'Doing', type: 'started' },
        { id: 'closed', name: 'Closed', type: 'done' },
      ],
      items: [{ key: 'SUP-7', title: 'Fix the invite email', status: 'open' }],
    }),
  }),
  { key: 'SUP-7', moveTo: 'doing' },
);

describe("the fake code host's PR state", () => {
  it('opens drafts, marks them ready, and reports review decisions and merged or closed PRs', async () => {
    const host = createFakeCodeHost();
    const r = { host: host.id, owner: 'acme', name: 'harbor' };
    const made = await host.createDraftPr!(r, { head: 'a', base: 'main', title: 'T', body: 'B' });
    expect(made).toMatchObject({ state: 'open', draft: true, review: 'none', checks: { state: 'pending' } });
    await host.markReady!(r, made.number);
    expect(await host.prStatus(r, made.number)).toMatchObject({ draft: false });
    await host.requestReview!(r, made.number, ['sam']);
    expect((await host.prStatus(r, made.number)).review).toBe('review_required');
    host.prs[0]!.review = 'approved';
    host.prs[0]!.checks = { state: 'passing', items: [] };
    expect(await host.prStatus(r, made.number)).toMatchObject({
      review: 'approved',
      checks: { state: 'passing' },
    });
    host.prs[0]!.state = 'merged';
    expect((await host.prStatus(r, made.number)).state).toBe('merged');
  });
});

describeCodeHostContract(
  'FakeCodeHost',
  () => ({
    provider: createFakeCodeHost({
      prs: [
        {
          repo: 'acme/harbor',
          number: 7,
          url: 'https://fakehost.invalid/acme/harbor/pull/7',
          title: 'Export',
          state: 'open',
          draft: false,
          head: 'hbr-14-export',
          base: 'main',
          checks: { state: 'passing', items: [] },
          review: 'review_required',
          mergeable: true,
        },
      ],
    }),
  }),
  {
    remotes: ['git@fakehost.invalid:acme/harbor.git', 'https://fakehost.invalid/acme/harbor'],
    repo: { owner: 'acme', name: 'harbor' },
    branchWithPr: 'hbr-14-export',
    draftPr: { head: 'hbr-20-draft', base: 'main' },
  },
);

// The same suites by kind: what a new provider's test calls.
describeProviderContract({
  kind: 'tracker',
  name: 'A tracker checked by kind',
  setup: () => ({ provider: createFakeTracker({ items: ITEMS }) }),
  options: { key: 'HBR-14' },
});

describe('status mapping', () => {
  it('maps tracker categories and names onto the normalized types', () => {
    expect(normalizeStatus({ type: 'unstarted', name: 'Todo' })).toBe('todo');
    expect(normalizeStatus({ type: 'started', name: 'In Progress' })).toBe('started');
    expect(normalizeStatus({ type: 'started', name: 'In Review' })).toBe('review');
    expect(normalizeStatus({ type: 'completed', name: 'Done' })).toBe('done');
    expect(normalizeStatus({ type: 'canceled', name: 'Canceled' })).toBe('canceled');
    expect(normalizeStatus({ type: 'backlog', name: 'Backlog' })).toBe('backlog');
    expect(normalizeStatus({ type: 'triage', name: 'Triage' })).toBe('backlog');
    expect(normalizeStatus({ name: "Won't do" })).toBe('canceled');
    expect(normalizeStatus({ name: 'QA' })).toBe('review');
    expect(normalizeStatus({ name: 'To Do' })).toBe('todo');
    expect(keyPrefix('hbr-12')).toBe('HBR');
  });
});

describe('remotes', () => {
  it('splits https, ssh and scp style remotes', () => {
    expect(splitRemote('https://github.com/acme/harbor.git')).toEqual({
      host: 'github.com',
      path: 'acme/harbor',
    });
    expect(splitRemote('git@github.com:acme/harbor.git')).toEqual({
      host: 'github.com',
      path: 'acme/harbor',
    });
    expect(splitRemote('ssh://git@github.com:22/acme/harbor')).toEqual({
      host: 'github.com',
      path: 'acme/harbor',
    });
    expect(splitRemote('nonsense')).toBeNull();
  });
});

describe('registry by kind', () => {
  it('keeps several trackers side by side, with a default that moves when one goes', () => {
    const a = createFakeTracker({ id: 'linear' });
    const b = createFakeTracker({ id: 'other' });
    const registry = new ProviderRegistry()
      .register({ kind: 'tracker', id: 'linear', displayName: 'Linear', auth: 'api_key', tested: true }, a)
      .register({ kind: 'tracker', id: 'other', displayName: 'Other', auth: 'none', tested: false }, b);
    expect(registry.all('tracker').map((t) => t.id)).toEqual(['linear', 'other']);
    expect(registry.get('tracker')).toBe(a);
    expect(registry.get('tracker', 'other')).toBe(b);
    expect(registry.manifest('tracker', 'other')?.tested).toBe(false);
    expect(registry.unregister('tracker', 'linear')).toBe(true);
    expect(registry.get('tracker')).toBe(b);
    expect(registry.unregister('tracker', 'linear')).toBe(false);
    registry.unregister('tracker', 'other');
    expect(registry.find('tracker')).toBeUndefined();
  });

  it('finds the code host for a remote among the registered hosts', () => {
    const registry = new ProviderRegistry()
      .register(
        { kind: 'code_host', id: 'fakehost', displayName: 'Fake', auth: 'none', tested: true },
        createFakeCodeHost(),
      )
      .register(
        { kind: 'code_host', id: 'other', displayName: 'Other', auth: 'none', tested: true },
        createFakeCodeHost({ id: 'other', host: 'git.other.invalid' }),
      );
    expect(registry.codeHostFor('git@git.other.invalid:a/b.git')).toEqual({
      provider: 'other',
      repo: { host: 'other', owner: 'a', name: 'b' },
    });
    expect(registry.codeHostFor('https://fakehost.invalid/a/b')?.provider).toBe('fakehost');
    expect(registry.codeHostFor('https://nowhere.invalid/a/b')).toBeNull();
    expect(registry.codeHostFor(null)).toBeNull();
    expect(registry.manifests().map((m) => m.id)).toEqual(['fakehost', 'other']);
  });
});

describe('secret stores', () => {
  it('saves and forgets, and the first source with a value wins', async () => {
    const store = memorySecretStore();
    await store.set('linear.apiKey', 'lin_1');
    const both = firstOf(store, memorySecrets({ 'linear.apiKey': 'env', 'github.token': 'gh' }));
    expect(await both.get('linear.apiKey')).toBe('lin_1');
    await store.delete('linear.apiKey');
    expect(await both.get('linear.apiKey')).toBe('env');
    expect(await both.get('github.token')).toBe('gh');
    expect(await both.get('missing')).toBeUndefined();
  });

  it('falls through a locked Keychain to the next source, and raises it when none has the secret', async () => {
    const locked = {
      get: async () => Promise.reject(new KeychainError('locked', 'Your Keychain is locked.')),
    };
    const both = firstOf(locked, memorySecrets({ 'github.token': 'gh' }));
    expect(await both.get('github.token')).toBe('gh');
    const error = await both.get('linear.apiKey').catch((e: unknown) => e);
    expect(isKeychainError(error)).toBe(true);
    expect(error).toMatchObject({ code: 'UNAVAILABLE', problem: 'locked' });
  });
});
