/**
 * Work with two trackers reached through their MCP servers (brief 8.2): a Jira-shaped one that
 * moves by transition and a Linear-shaped one, both fakes in memory. Sync shows each item once,
 * priorities and statuses come from each tracker, a move runs only through the confirm-tier
 * procedure and lands on the right tracker, reassigning an item on the tracker's side takes it
 * out of Work, and two projects linked to two teams each get their own items. Nothing reaches a
 * real service.
 */
import { createMcpHost } from '@strukt/provider-mcp';
import { fakeLinearServer, fakeTrackerServer, memoryConnector } from '@strukt/provider-mcp/testing';
import { memorySecretStore, ProviderRegistry } from '@strukt/providers';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { listProcedures } from './index';
import { startTestDaemon, type TestDaemon } from './test-helpers';

const LINEAR_URL = 'https://mcp.linear.app/mcp';

let daemon: TestDaemon | undefined;
const dirs: string[] = [];
afterEach(async () => {
  await daemon?.close();
  daemon = undefined;
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const temp = () => {
  const dir = mkdtempSync(join(tmpdir(), 'strukt-work-trackers-'));
  dirs.push(dir);
  return dir;
};

async function twoTrackers() {
  const secrets = memorySecretStore();
  const registry = new ProviderRegistry();
  const jira = fakeTrackerServer({ token: 'jira-token-1' });
  const linear = fakeLinearServer();
  daemon = await startTestDaemon({ providers: registry, secrets }, (core) => ({
    mcp: createMcpHost(core.database, {
      secrets,
      registry,
      connector: memoryConnector({ 'jira-mcp': jira, [LINEAR_URL]: linear }),
    }),
  }));
  const { api } = daemon.client();
  // Linear's hosted server maps itself as it connects; Jira is mapped after you confirm.
  await api.mcp.add.mutate({
    id: 'linear-mcp',
    displayName: 'Linear (MCP)',
    config: { transport: 'http', url: LINEAR_URL },
    confirmed: true,
  });
  await api.mcp.add.mutate({
    id: 'jira',
    displayName: 'Jira',
    config: { transport: 'stdio', command: 'npx', args: ['-y', 'jira-mcp'], secretEnv: ['JIRA_API_TOKEN'] },
    secrets: { JIRA_API_TOKEN: 'jira-token-1' },
    confirmed: true,
  });
  const proposal = await api.mcp.propose.mutate({ id: 'jira', category: 'tracker' });
  await api.mcp.confirmMapping.mutate({ id: 'jira', mapping: proposal.mapping, confirmed: true });
  return { api, jira, linear };
}

const keys = (cards: { provider: string | null; key: string | null }[]) =>
  cards.map((c) => `${c.provider}:${c.key}`).sort();

describe('Work with two MCP trackers', () => {
  it('syncs both, each item once, with its own priority and statuses', async () => {
    const { api } = await twoTrackers();
    const refreshed = await api.work.refresh.mutate({});
    expect(refreshed).toEqual(
      expect.arrayContaining([
        { provider: 'mcp-jira', ok: true, count: 2 },
        { provider: 'mcp-linear-mcp', ok: true, count: 2 },
      ]),
    );
    // A second sync adds nothing: each item shows once.
    await api.work.refresh.mutate({});
    const board = await api.work.board.query({});
    const tracked = board.cards.filter((c) => c.provider);
    expect(keys(tracked)).toEqual([
      'mcp-jira:SUP-7',
      'mcp-jira:SUP-9',
      'mcp-linear-mcp:ENG-12',
      'mcp-linear-mcp:ENG-14',
    ]);
    expect(Object.fromEntries(tracked.map((c) => [c.key, c.priority]))).toEqual({
      'SUP-7': { level: 'high', name: 'High' },
      'SUP-9': { level: 'urgent', name: 'Highest' },
      'ENG-12': { level: 'high', name: 'High' },
      'ENG-14': null,
    });
    expect(Object.fromEntries(tracked.map((c) => [c.key, c.status]))).toMatchObject({
      'SUP-7': 'To Do',
      'SUP-9': 'In Progress',
      'ENG-12': 'Todo',
      'ENG-14': 'In Progress',
    });
    // Each tracker lists its own statuses: Jira's transitions, Linear's team states.
    const jiraStatuses = await api.work.statuses.query({ workItemId: 'mcp-jira:SUP-7' });
    expect(jiraStatuses.map((s) => s.name)).toEqual(['To Do', 'In Progress', 'In Review', 'Done']);
    const linearStatuses = await api.work.statuses.query({ workItemId: 'mcp-linear-mcp:ENG-12' });
    expect(linearStatuses.map((s) => s.name)).toEqual([
      'Backlog',
      'Todo',
      'In Progress',
      'In Review',
      'Done',
      'Canceled',
    ]);
  });

  it('moves a status on the tracker it belongs to, through a confirm-tier procedure only', async () => {
    const { api, jira, linear } = await twoTrackers();
    await api.work.refresh.mutate({});
    expect(listProcedures().find((p) => p.path === 'work.moveStatus')?.meta?.tier).toBe('confirm');
    await api.work.moveStatus.mutate({ workItemId: 'mcp-jira:SUP-7', statusId: 'In Review' });
    expect(jira.issues.find((i) => i.key === 'SUP-7')?.status).toBe('In Review');
    expect(linear.moves).toEqual([]);
    await api.work.moveStatus.mutate({ workItemId: 'mcp-linear-mcp:ENG-12', statusId: 'In Progress' });
    expect(linear.moves).toEqual(['st-progress']);
    const board = await api.work.board.query({});
    expect(board.cards.find((c) => c.key === 'SUP-7')?.status).toBe('In Review');
    expect(board.cards.find((c) => c.key === 'ENG-12')?.status).toBe('In Progress');
  });

  it('takes an item out of Work when it is reassigned on the tracker, and back when it returns', async () => {
    const { api, jira, linear } = await twoTrackers();
    await api.work.refresh.mutate({});
    jira.issues.find((i) => i.key === 'SUP-9')!.assignee = 'sam';
    linear.issues.find((i) => i.id === 'ENG-15')!.assignee = 'me';
    await api.work.refresh.mutate({});
    const after = keys((await api.work.board.query({})).cards.filter((c) => c.provider));
    expect(after).not.toContain('mcp-jira:SUP-9');
    expect(after).toContain('mcp-linear-mcp:ENG-15');
    jira.issues.find((i) => i.key === 'SUP-9')!.assignee = 'me';
    await api.work.refresh.mutate({});
    expect(keys((await api.work.board.query({})).cards.filter((c) => c.provider))).toContain(
      'mcp-jira:SUP-9',
    );
  });

  it('routes two projects on two teams to their own items', async () => {
    const { api } = await twoTrackers();
    const web = daemon!.core.projects.create({ repoPath: temp(), name: 'web' });
    const support = daemon!.core.projects.create({ repoPath: temp(), name: 'support' });
    daemon!.core.projects.update({
      projectId: web.id,
      trackers: [{ integrationId: 'mcp-linear-mcp', keyPrefixes: ['ENG'], matchWords: [] }],
    });
    daemon!.core.projects.update({
      projectId: support.id,
      trackers: [{ integrationId: 'mcp-jira', keyPrefixes: ['SUP'], matchWords: [] }],
    });
    await api.work.refresh.mutate({});
    const of = async (projectId: string) =>
      keys((await api.work.board.query({ projectId })).cards.filter((c) => c.provider));
    expect(await of(web.id)).toEqual(['mcp-linear-mcp:ENG-12', 'mcp-linear-mcp:ENG-14']);
    expect(await of(support.id)).toEqual(['mcp-jira:SUP-7', 'mcp-jira:SUP-9']);
  });

  it('shows two Linear workspaces through two MCP servers, the same key in each as two issues', async () => {
    const secrets = memorySecretStore();
    const registry = new ProviderRegistry();
    // Each server entry signs in to its own workspace; the header stands in for that sign-in.
    const acme = fakeLinearServer();
    const other = fakeLinearServer({ workspace: 'other-co' });
    daemon = await startTestDaemon({ providers: registry, secrets }, (core) => ({
      mcp: createMcpHost(core.database, {
        secrets,
        registry,
        connector: memoryConnector({
          [LINEAR_URL]: (t) =>
            (t.transport !== 'stdio' && t.headers['X-Workspace'] === 'other' ? other : acme)(),
        }),
      }),
    }));
    const { api } = daemon.client();
    for (const [id, ws] of [
      ['linear-acme', 'acme'],
      ['linear-other', 'other'],
    ] as const)
      await api.mcp.add.mutate({
        id,
        displayName: `Linear ${ws}`,
        config: { transport: 'http', url: LINEAR_URL, headers: { 'X-Workspace': ws } },
        confirmed: true,
      });
    await api.work.refresh.mutate({});
    expect(keys((await api.work.board.query({})).cards.filter((c) => c.provider))).toEqual([
      'mcp-linear-acme:ENG-12',
      'mcp-linear-acme:ENG-14',
      'mcp-linear-other:ENG-12',
      'mcp-linear-other:ENG-14',
    ]);
    // A move lands only in the workspace the item came from.
    await api.work.moveStatus.mutate({ workItemId: 'mcp-linear-other:ENG-12', statusId: 'Done' });
    expect(other.moves).toEqual(['st-done']);
    expect(acme.moves).toEqual([]);
  });
});
