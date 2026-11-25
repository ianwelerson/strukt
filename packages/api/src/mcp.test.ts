import { createMcpHost } from '@strukt/provider-mcp';
import { fakeTrackerServer, memoryConnector } from '@strukt/provider-mcp/testing';
import { memorySecretStore, ProviderRegistry } from '@strukt/providers';
import { createFakeTracker } from '@strukt/providers/testing';
import { afterEach, describe, expect, it } from 'vitest';
import { startTestDaemon, type TestDaemon } from './test-helpers';

let daemon: TestDaemon | undefined;
afterEach(async () => {
  await daemon?.close();
  daemon = undefined;
});

describe('MCP integrations over the API', () => {
  it('puts the Jira MCP’s issues, mapped as a task tracker, into Work next to Linear’s', async () => {
    const secrets = memorySecretStore();
    const registry = new ProviderRegistry().register(
      {
        kind: 'tracker',
        id: 'linear',
        displayName: 'Linear',
        auth: 'api_key',
        secret: 'linear.apiKey',
        tested: true,
      },
      createFakeTracker({
        id: 'linear',
        displayName: 'Linear',
        items: [{ key: 'HBR-1', title: 'From Linear', status: 'st-todo' }],
      }),
    );
    const jira = fakeTrackerServer({ token: 'jira-token-1' });
    daemon = await startTestDaemon({ providers: registry, secrets }, (core) => ({
      mcp: createMcpHost(core.database, {
        secrets,
        registry,
        connector: memoryConnector({ 'jira-mcp': jira }),
      }),
    }));
    const { api } = daemon.client();
    await api.integrations.connect.mutate({ providerId: 'linear', secret: 'lin_api_secret1' });

    // You see the exact command, then confirm it.
    const config = {
      transport: 'stdio' as const,
      command: 'npx',
      args: ['-y', 'jira-mcp@1.2.0'],
      env: { JIRA_HOST: 'acme.atlassian.example' },
      secretEnv: ['JIRA_API_TOKEN'],
    };
    const preview = await api.mcp.preview.query({ displayName: 'Jira', config });
    expect(preview).toMatchObject({ id: 'jira', command: 'npx -y jira-mcp@1.2.0' });
    const added = await api.mcp.add.mutate({
      displayName: 'Jira',
      config,
      secrets: { JIRA_API_TOKEN: 'jira-token-1' },
      confirmed: true,
    });
    // Its tools are clearly a tracker's, so connecting maps it at once (decision 11).
    expect(added).toMatchObject({ status: 'connected', suggestedCategory: 'tracker', category: 'tracker' });
    expect(added.mapping?.fit.label).toBe('5 of 5 tracker actions');
    expect(JSON.stringify(added)).not.toContain('jira-token-1');

    // Proposing again and confirming keeps it mapped.
    const proposal = await api.mcp.propose.mutate({ id: 'jira', category: 'tracker' });
    expect(proposal.fit.label).toBe('5 of 5 tracker actions');
    const mapped = await api.mcp.confirmMapping.mutate({
      id: 'jira',
      mapping: proposal.mapping,
      confirmed: true,
    });
    expect(mapped.providerId).toBe('mcp-jira');

    // It is a Community tracker in Integrations, and Work syncs it next to Linear.
    const list = await api.integrations.list.query();
    expect(list.find((i) => i.id === 'mcp-jira')).toMatchObject({ state: 'connected', tested: false });
    const refreshed = await api.work.refresh.mutate({});
    expect(refreshed).toEqual(
      expect.arrayContaining([
        { provider: 'linear', ok: true, count: 1 },
        { provider: 'mcp-jira', ok: true, count: 2 },
      ]),
    );
    const board = await api.work.board.query({});
    expect(board.cards.map((c) => [c.provider, c.key]).sort()).toEqual([
      ['linear', 'HBR-1'],
      ['mcp-jira', 'SUP-7'],
      ['mcp-jira', 'SUP-9'],
    ]);
    const detail = await api.work.item.query({ workItemId: 'mcp-jira:SUP-7' });
    expect(detail.description).toBe('Seen on 360 px wide phones.');

    // What it gives you, read from its tools: nothing is called, and no secret comes back.
    const calls = jira.comments.length;
    const profile = await api.mcp.profile.query({ id: 'jira' });
    expect(profile).toMatchObject({
      id: 'jira',
      category: 'tracker',
      categoryFrom: 'tools',
      signIn: { kind: 'env', secrets: ['JIRA_API_TOKEN'], scopes: [] },
    });
    expect(profile.operations.map((o) => o.id)).toEqual(
      expect.arrayContaining(['search', 'read', 'status', 'comment', 'projects']),
    );
    expect(profile.lookups.map((t) => t.name)).toContain('jira_search');
    expect(profile.writes.map((t) => t.name)).toContain('jira_transition_issue');
    expect(JSON.stringify(profile)).not.toContain('jira-token-1');
    expect(jira.comments.length).toBe(calls);
  });

  it('says plainly when the engine has no MCP host', async () => {
    daemon = await startTestDaemon();
    const { api } = daemon.client();
    expect(await api.mcp.list.query()).toEqual([]);
    await expect(api.mcp.tools.query({ id: 'jira' })).rejects.toThrow(/set up by the engine/);
    await expect(api.mcp.profile.query({ id: 'jira' })).rejects.toThrow(/set up by the engine/);
    await expect(api.mcp.discover.query({ id: 'stats' })).rejects.toThrow(/set up by the engine/);
  });
});
