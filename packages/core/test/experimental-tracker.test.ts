/**
 * An experimental tracker (Jira's shape: a token with a site and an email) connects from its
 * card in Experimental integrations. Its account details go to the Keychain with the token and
 * leave with it.
 */
import { openDatabase, type Database } from '@strukt/db';
import {
  memorySecretStore,
  ProviderRegistry,
  type ExperimentalProvider,
  type ProviderManifest,
  type SecretStore,
} from '@strukt/providers';
import { createFakeProvider, createFakeTracker } from '@strukt/providers/testing';
import { StruktError } from '@strukt/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { createCore, type Core } from '../src/index';

let database: Database;
let core: Core;
afterEach(async () => {
  await core.shutdown();
  database.close();
});

const MANIFEST: ProviderManifest<'tracker'> = {
  kind: 'tracker',
  id: 'acme-tracker',
  displayName: 'Acme',
  auth: 'api_key',
  authMethods: ['api_key'],
  secret: 'acme.token',
  accountFields: [
    { id: 'site', label: 'Site', placeholder: 'https://team.acme.example', secret: 'acme.site' },
    { id: 'email', label: 'Email', secret: 'acme.email' },
  ],
  tested: false,
  stability: 'experimental',
};

function setup(store: SecretStore = memorySecretStore()) {
  database = openDatabase({ file: ':memory:' });
  const registry = new ProviderRegistry().register(
    { kind: 'agent', id: 'claude', displayName: 'Claude', auth: 'none', tested: true },
    createFakeProvider({ id: 'claude', displayName: 'Claude' }),
  );
  const def: ExperimentalProvider<'tracker'> = {
    manifest: MANIFEST,
    create: () => ({
      ...createFakeTracker({ id: 'acme-tracker', displayName: 'Acme' }),
      // Signs in only with the token and both details, as Jira does.
      async whoami() {
        const [token, site, email] = await Promise.all([
          store.get('acme.token'),
          store.get('acme.site'),
          store.get('acme.email'),
        ]);
        if (token !== 'acme-token-1234' || !site || !email)
          throw new StruktError('UNAUTHORIZED', 'Acme didn’t accept the token.');
        return { name: email };
      },
    }),
  };
  core = createCore(database, { providers: registry, ai: { registry }, secrets: store, experimental: [def] });
  return { registry, store };
}

const card = () => core.experimental.list().integrations.find((i) => i.id === 'acme-tracker')!;

describe('an experimental tracker', () => {
  it('shows no connection while it is off, and stays out of the main list', () => {
    setup();
    expect(card().connection).toBeNull();
    core.experimental.set({ providerId: 'acme-tracker', on: true, confirmed: true });
    expect(core.integrations.list().map((i) => i.id)).not.toContain('acme-tracker');
    expect(card().connection).toEqual({
      state: 'not_connected',
      account: null,
      error: null,
      accountFields: [
        { id: 'site', label: 'Site', placeholder: 'https://team.acme.example' },
        { id: 'email', label: 'Email', placeholder: null },
      ],
    });
  });

  it('asks for every account detail, keeps them in the Keychain with the token, and forgets them all', async () => {
    const { store } = setup();
    core.experimental.set({ providerId: 'acme-tracker', on: true, confirmed: true });
    await expect(
      core.integrations.connect({
        providerId: 'acme-tracker',
        secret: 'acme-token-1234',
        email: 'me@acme.example',
      }),
    ).rejects.toThrow('Add your Acme site to connect.');
    expect(await store.get('acme.token')).toBeUndefined();

    await core.integrations.connect({
      providerId: 'acme-tracker',
      secret: 'acme-token-1234',
      site: 'https://team.acme.example',
      email: 'me@acme.example',
    });
    expect(await store.get('acme.site')).toBe('https://team.acme.example');
    expect(await store.get('acme.email')).toBe('me@acme.example');
    expect(card().connection).toMatchObject({ state: 'connected', account: 'me@acme.example' });
    expect(core.integrations.connected('tracker')).toEqual(['acme-tracker']);

    await core.integrations.disconnect({ providerId: 'acme-tracker' });
    for (const name of ['acme.token', 'acme.site', 'acme.email'])
      expect(await store.get(name)).toBeUndefined();
    expect(card().connection?.state).toBe('not_connected');
  });

  it('puts back the details it had when a new token is refused', async () => {
    const { store } = setup(
      memorySecretStore({
        'acme.token': 'acme-token-1234',
        'acme.site': 'https://old.acme.example',
        'acme.email': 'old@acme.example',
      }),
    );
    core.experimental.set({ providerId: 'acme-tracker', on: true, confirmed: true });
    await expect(
      core.integrations.connect({
        providerId: 'acme-tracker',
        secret: 'wrong-token-0000',
        site: 'https://new.acme.example',
        email: 'new@acme.example',
      }),
    ).rejects.toThrow('Acme didn’t accept the token.');
    expect(await store.get('acme.token')).toBe('acme-token-1234');
    expect(await store.get('acme.site')).toBe('https://old.acme.example');
    expect(await store.get('acme.email')).toBe('old@acme.example');
  });

  it('refuses an email that isn’t one', async () => {
    setup();
    core.experimental.set({ providerId: 'acme-tracker', on: true, confirmed: true });
    await expect(
      core.integrations.connect({
        providerId: 'acme-tracker',
        secret: 'acme-token-1234',
        site: 'https://team.acme.example',
        email: 'not-an-email',
      }),
    ).rejects.toThrow();
  });
});
