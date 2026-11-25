import { memorySecretStore, ProviderRegistry } from '@strukt/providers';
import {
  createFakeProvider,
  createSampleExperimentalAgent,
  SAMPLE_EXPERIMENTAL_ID,
} from '@strukt/providers/testing';
import { afterEach, describe, expect, it } from 'vitest';
import { listProcedures } from './index';
import { startTestDaemon, type TestDaemon } from './test-helpers';

let daemon: TestDaemon | undefined;
afterEach(async () => {
  await daemon?.close();
  daemon = undefined;
});

describe('experimental integrations over the API', () => {
  it('lists them, switches one only when confirmed, and never through settings set', async () => {
    const registry = new ProviderRegistry().register(
      { kind: 'agent', id: 'claude', displayName: 'Claude', auth: 'none', tested: true },
      createFakeProvider({ id: 'claude', displayName: 'Claude' }),
    );
    daemon = await startTestDaemon({
      providers: registry,
      ai: { registry },
      experimental: [createSampleExperimentalAgent()],
    });
    const { api } = daemon.client();

    const before = await api.integrations.experimental.query();
    expect(before.enabled).toBe(false);
    expect(before.integrations.map((i) => [i.id, i.on])).toEqual([[SAMPLE_EXPERIMENTAL_ID, false]]);

    await expect(
      api.integrations.setExperimental.mutate({ providerId: SAMPLE_EXPERIMENTAL_ID, on: true }),
    ).rejects.toThrow(/Confirm first/);
    await expect(
      api.settings.set.mutate({
        key: 'experimental.providers',
        value: { [SAMPLE_EXPERIMENTAL_ID]: true },
        scope: { scope: 'global' },
      }),
    ).rejects.toThrow(/Only you turn on an experimental integration/);

    const after = await api.integrations.setExperimental.mutate({
      providerId: SAMPLE_EXPERIMENTAL_ID,
      on: true,
      confirmed: true,
    });
    expect(after).toMatchObject({ enabled: true, integrations: [{ on: true }] });
    expect((await api.ai.providers.query()).map((p) => p.label)).toEqual([
      'Claude',
      'Sample agent (experimental)',
    ]);
    // Connections' built-in list and health don't count it.
    expect((await api.integrations.list.query()).map((i) => i.id)).toEqual(['claude']);

    // Only you switch them: Home never runs it.
    const tiers = Object.fromEntries(listProcedures().map((p) => [p.path, p.meta?.tier]));
    expect(tiers['integrations.setExperimental']).toBe('never');
    expect(tiers['integrations.experimental']).toBe('read');
  });

  it('adds a local ACP agent only through its own procedure, after a confirm, and keeps its key out of settings', async () => {
    const registry = new ProviderRegistry().register(
      { kind: 'agent', id: 'claude', displayName: 'Claude', auth: 'none', tested: true },
      createFakeProvider({ id: 'claude', displayName: 'Claude' }),
    );
    daemon = await startTestDaemon({
      providers: registry,
      ai: { registry },
      secrets: memorySecretStore(),
      acp: {
        define: (id, agent) => createSampleExperimentalAgent({ id, displayName: agent.name }),
        validate: (agent) => ({ command: agent.command }),
        check: async (id) => ({
          id,
          ok: true,
          agent: null,
          protocolVersion: 1,
          authMethods: [],
          problem: null,
        }),
        signIn: async (_id, agent) => ({ command: agent.command }),
      },
    });
    const { api } = daemon.client();
    await expect(
      api.settings.set.mutate({
        key: 'experimental.acpAgents',
        value: { 'acp-x': { name: 'X', command: '/bin/x', args: [], stateDir: '~/.x' } },
        scope: { scope: 'global' },
      }),
    ).rejects.toThrow(/Only you add a local ACP agent/);
    const input = { name: 'My agent', command: '/opt/my-agent', args: ['acp'], stateDir: '~/.my-agent' };
    await expect(api.integrations.addAcpAgent.mutate(input)).rejects.toThrow(/Confirm first/);
    const added = await api.integrations.addAcpAgent.mutate({
      ...input,
      keyEnv: 'MY_KEY',
      key: 'k-secret-123',
      confirmed: true,
    });
    expect(added.id).toBe('acp-my-agent');
    expect(added.state.integrations).toMatchObject([
      { id: 'acp-my-agent', on: false, local: { keyEnv: 'MY_KEY' } },
    ]);
    expect(JSON.stringify(await api.settings.get.query({}))).not.toContain('k-secret-123');
    await expect(
      api.integrations.acpSignIn.mutate({ id: 'acp-my-agent', methodId: 'login' }),
    ).rejects.toThrow(/Confirm first/);
    expect((await api.integrations.removeAcpAgent.mutate({ id: 'acp-my-agent' })).integrations).toEqual([]);
    const tiers = Object.fromEntries(listProcedures().map((p) => [p.path, p.meta?.tier]));
    for (const p of ['addAcpAgent', 'removeAcpAgent', 'checkAcpAgent', 'acpSignIn'])
      expect(tiers[`integrations.${p}`]).toBe('never');
  });
});
