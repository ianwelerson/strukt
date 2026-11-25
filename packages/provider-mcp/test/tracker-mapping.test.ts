import { integrations, mcpServers, openDatabase, eq } from '@strukt/db';
import { memorySecretStore, ProviderRegistry } from '@strukt/providers';
import { describeProviderContract } from '@strukt/providers/contract';
import { afterEach, describe, expect, it } from 'vitest';
import { createMcpHost, heuristicMapping, knownMapping, priorityFrom, type McpTool } from '../src/index';
import { fakeLinearServer, fakeToolsServer, fakeTrackerServer, memoryConnector } from '../src/testing';

const LINEAR_URL = 'https://mcp.linear.app/mcp';

const close: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const c of close.splice(0)) await c();
});

/** A host with Linear's hosted server (a fake, in memory) added the way its card adds it. */
async function linearHost(server = fakeLinearServer()) {
  const database = openDatabase({ file: ':memory:' });
  const registry = new ProviderRegistry();
  const mapped: string[] = [];
  const host = createMcpHost(database, {
    secrets: memorySecretStore(),
    connector: memoryConnector({ [LINEAR_URL]: server }),
    registry,
    onMapped: (id) => mapped.push(id),
  });
  const dispose = async () => {
    await host.close();
    database.close();
  };
  await host.add({
    id: 'linear-mcp',
    displayName: 'Linear (MCP)',
    source: 'recommended',
    config: { transport: 'http', url: LINEAR_URL },
    confirmed: true,
  });
  return { database, registry, host, server, mapped, dispose };
}

async function jiraHost() {
  const database = openDatabase({ file: ':memory:' });
  const registry = new ProviderRegistry();
  const host = createMcpHost(database, {
    secrets: memorySecretStore(),
    connector: memoryConnector({ 'jira-mcp': fakeTrackerServer() }),
    registry,
  });
  await host.add({
    id: 'jira',
    displayName: 'Jira',
    config: { transport: 'stdio', command: 'npx', args: ['-y', 'jira-mcp'] },
    confirmed: true,
  });
  host.setCategory({ id: 'jira', category: 'tracker' });
  await host.check({ id: 'jira' });
  return {
    registry,
    host,
    dispose: async () => {
      await host.close();
      database.close();
    },
  };
}

describeProviderContract({
  kind: 'tracker',
  name: 'An MCP tracker on a Linear-like server',
  setup: async () => {
    const h = await linearHost();
    return { provider: h.registry.get('tracker', 'mcp-linear-mcp'), dispose: h.dispose };
  },
  options: { key: 'ENG-12', moveTo: 'In Review' },
});

describeProviderContract({
  kind: 'tracker',
  name: 'An MCP tracker on a Jira-like server (moves by transition)',
  setup: async () => {
    const h = await jiraHost();
    return { provider: h.registry.get('tracker', 'mcp-jira'), dispose: h.dispose };
  },
  options: { key: 'SUP-7', moveTo: 'In Review' },
});

describe('mapping a tracker as part of connecting', () => {
  it("maps Linear's hosted server from its known tools, at once", async () => {
    const h = await linearHost();
    close.push(h.dispose);
    const view = h.host.get('linear-mcp');
    expect(view).toMatchObject({
      category: 'tracker',
      providerId: 'mcp-linear-mcp',
      needsMapping: false,
      proposal: null,
    });
    expect(view.mapping?.fit.label).toBe('5 of 5 tracker actions');
    expect(view.mapping?.rows.find((r) => r.action === 'statuses')).toMatchObject({
      tool: 'list_issue_statuses',
      args: { team: '{{container}}' },
    });
    // Work is told to fetch its items now.
    expect(h.mapped).toEqual(['mcp-linear-mcp']);
    // It is a tracker integration, so projects can link it like any tracker.
    const row = h.database.db.select().from(integrations).where(eq(integrations.id, 'mcp-linear-mcp')).get();
    expect(row).toMatchObject({ kind: 'tracker', status: 'connected' });
    const items = await h.registry.get('tracker', 'mcp-linear-mcp').listAssigned();
    expect(items.map((i) => [i.ref.key, i.status.id, i.status.type, i.container])).toEqual([
      ['ENG-12', 'Todo', 'todo', 'ENG'],
      ['ENG-14', 'In Progress', 'started', 'ENG'],
    ]);
  });

  it('moves a status by the id the tracker lists it with', async () => {
    const h = await linearHost();
    close.push(h.dispose);
    const tracker = h.registry.get('tracker', 'mcp-linear-mcp');
    await tracker.setStatus('ENG-12', 'In Review');
    expect(h.server.moves).toEqual(['st-review']);
    expect((await tracker.getItem('ENG-12')).status).toMatchObject({ id: 'In Review', type: 'review' });
  });

  it("reads an item's comments with Linear's list_comments, and takes one back", async () => {
    const h = await linearHost();
    close.push(h.dispose);
    const tracker = h.registry.get('tracker', 'mcp-linear-mcp');
    await tracker.comment('ENG-12', 'First note');
    await tracker.comment('ENG-12', 'Second note');
    const detail = await tracker.getItem('ENG-12');
    expect(detail.comments.map((c) => [c.body, c.author])).toEqual([
      ['First note', 'You'],
      ['Second note', 'You'],
    ]);
    await tracker.deleteComment!('ENG-12', detail.comments[0]!.id);
    expect((await tracker.getItem('ENG-12')).comments.map((c) => c.body)).toEqual(['Second note']);
  });

  it('adds the comment actions to a Linear mapping saved before they existed', async () => {
    const h = await linearHost();
    close.push(h.dispose);
    const row = h.database.db.select().from(mcpServers).where(eq(mcpServers.id, 'linear-mcp')).get()!;
    const saved = row.mapping as { category: string; actions: Record<string, unknown> };
    const { comments: _c, deleteComment: _d, ...older } = saved.actions;
    h.database.db
      .update(mcpServers)
      .set({ mapping: { ...saved, actions: older } as never })
      .where(eq(mcpServers.id, 'linear-mcp'))
      .run();
    h.host.syncProviders();
    const tracker = h.registry.get('tracker', 'mcp-linear-mcp');
    await tracker.comment('ENG-14', 'Still read');
    expect((await tracker.getItem('ENG-14')).comments.map((c) => c.body)).toEqual(['Still read']);
    expect(tracker.deleteComment).toBeTypeOf('function');
  });

  it("reads each item's priority from a Linear-like server, and none for No priority", async () => {
    const h = await linearHost();
    close.push(h.dispose);
    const items = await h.registry.get('tracker', 'mcp-linear-mcp').listAssigned();
    expect(items.map((i) => [i.ref.key, i.priority ?? null])).toEqual([
      ['ENG-12', { level: 'high', name: 'High' }],
      ['ENG-14', null],
    ]);
  });

  it("reads Jira's priority names onto Strukt's levels", async () => {
    const h = await jiraHost();
    close.push(h.dispose);
    const tracker = h.registry.get('tracker', 'mcp-jira');
    const items = await tracker.listAssigned();
    expect(items.map((i) => [i.ref.key, i.priority ?? null])).toEqual([
      ['SUP-7', { level: 'high', name: 'High' }],
      ['SUP-9', { level: 'urgent', name: 'Highest' }],
    ]);
    expect((await tracker.getItem('SUP-9')).priority).toEqual({ level: 'urgent', name: 'Highest' });
  });

  it('creates an item in the team you pick, like a built-in tracker', async () => {
    const h = await linearHost();
    close.push(h.dispose);
    const tracker = h.registry.get('tracker', 'mcp-linear-mcp');
    expect(tracker.capabilities.has('createItem')).toBe(true);
    const teams = await tracker.containers!();
    expect(teams).toEqual([{ id: 'team-eng', name: 'Engineering', key: 'ENG', labels: [] }]);
    const created = await tracker.createItem!({
      container: 'team-eng',
      title: 'Price rounds down',
      description: 'In `src/price.ts`',
      labels: [],
    });
    expect(created).toMatchObject({
      provider: 'mcp-linear-mcp',
      key: expect.stringMatching(/^ENG-\d+$/),
      title: 'Price rounds down',
    });
    expect(created.url).toContain(`/issue/${created.key}`);
    expect(h.server.issues.at(-1)).toMatchObject({ title: 'Price rounds down', team: 'Engineering' });
  });

  it('signing in again keeps the mapping', async () => {
    const h = await linearHost();
    close.push(h.dispose);
    h.host.setCategory({ id: 'linear-mcp', category: 'tracker' });
    expect(h.host.get('linear-mcp').providerId).toBe('mcp-linear-mcp');
  });

  it('keeps a proposal to confirm when an action has no clear tool', async () => {
    // A Linear server that lost its status tools: 3 of 5 actions match.
    const h = await linearHost(fakeLinearServer({ without: ['list_issue_statuses', 'save_issue'] }));
    close.push(h.dispose);
    const view = h.host.get('linear-mcp');
    expect(view.mapping).toBeNull();
    expect(view.providerId).toBeNull();
    expect(view.needsMapping).toBe(true);
    expect(view.proposal?.fit.label).toBe('3 of 5 tracker actions');
    expect(h.mapped).toEqual([]);
    expect(h.registry.find('tracker', 'mcp-linear-mcp')).toBeUndefined();

    // You confirm it: then it is a tracker (without status moves).
    const proposal = await h.host.propose({ id: 'linear-mcp', category: 'tracker' });
    expect(proposal.sources.listAssigned).toBe('known');
    h.host.confirmMapping({ id: 'linear-mcp', mapping: proposal.mapping, confirmed: true });
    expect(h.host.get('linear-mcp')).toMatchObject({ needsMapping: false, proposal: null });
    expect(h.mapped).toEqual(['mcp-linear-mcp']);
    expect(h.registry.get('tracker', 'mcp-linear-mcp').capabilities.has('setStatus')).toBe(false);
  });

  it('maps a server that connected before, at start, from the tools it listed', async () => {
    const h = await linearHost();
    close.push(h.dispose);
    // As an older version left it: connected, a tracker, never mapped.
    h.database.db
      .update(mcpServers)
      .set({ mapping: null, mappedAt: null })
      .where(eq(mcpServers.id, 'linear-mcp'))
      .run();
    h.host.syncProviders();
    expect(h.host.get('linear-mcp').needsMapping).toBe(true);
    expect(await h.host.autoMapAll()).toEqual(['linear-mcp']);
    expect(h.host.get('linear-mcp').providerId).toBe('mcp-linear-mcp');
  });

  it('maps a tracker on a server it does not know, from its tool names, on Map it', async () => {
    const h = await jiraHost();
    close.push(h.dispose);
    // Its tools fit every tracker action, so connecting mapped it already.
    expect(h.host.get('jira')).toMatchObject({ providerId: 'mcp-jira', needsMapping: false });
    const again = await h.host.autoMap({ id: 'jira' });
    expect(again.result).toBe('skipped');
  });

  it('leaves servers of other kinds alone', async () => {
    const database = openDatabase({ file: ':memory:' });
    const answer = () => '[]';
    const host = createMcpHost(database, {
      connector: memoryConnector({
        'logs-mcp': fakeToolsServer([
          { name: 'search_logs', answer },
          { name: 'list_incidents', answer },
          { name: 'list_alerts', answer },
        ]),
      }),
      registry: new ProviderRegistry(),
    });
    close.push(async () => {
      await host.close();
      database.close();
    });
    await host.add({
      id: 'logs',
      displayName: 'Logs',
      config: { transport: 'stdio', command: 'npx', args: ['-y', 'logs-mcp'] },
      confirmed: true,
    });
    expect(host.get('logs')).toMatchObject({
      status: 'connected',
      mapping: null,
      proposal: null,
      needsMapping: false,
    });
  });

  it('maps a tracker you added by hand, with no kind picked, from what its tools clearly are', async () => {
    const database = openDatabase({ file: ':memory:' });
    const registry = new ProviderRegistry();
    const host = createMcpHost(database, {
      connector: memoryConnector({ 'jira-mcp': fakeTrackerServer() }),
      registry,
    });
    close.push(async () => {
      await host.close();
      database.close();
    });
    await host.add({
      id: 'jira',
      displayName: 'Jira',
      config: { transport: 'stdio', command: 'npx', args: ['-y', 'jira-mcp'] },
      confirmed: true,
    });
    expect(host.get('jira')).toMatchObject({
      category: 'tracker',
      providerId: 'mcp-jira',
      needsMapping: false,
    });
    const items = await registry.get('tracker', 'mcp-jira').listAssigned();
    expect(items.map((i) => i.ref.key)).toEqual(['SUP-7', 'SUP-9']);
  });
});

describe('known mappings', () => {
  const tool = (name: string, props: string[], required: string[] = []): McpTool => ({
    name,
    description: '',
    inputSchema: { type: 'object', properties: Object.fromEntries(props.map((p) => [p, {}])), required },
  });

  it("uses Linear's older tool names when the server lists those", () => {
    const m = knownMapping(LINEAR_URL, [
      tool('list_my_issues', []),
      tool('get_issue', ['id'], ['id']),
      tool('create_comment', ['issueId', 'body'], ['issueId', 'body']),
      tool('list_issue_statuses', ['teamId'], ['teamId']),
      tool('update_issue', ['id', 'stateId'], ['id']),
    ]);
    expect(m?.actions.listAssigned?.tool).toBe('list_my_issues');
    expect(Object.keys(m?.actions ?? {})).toHaveLength(5);
  });

  it('leaves out a known tool whose arguments changed', () => {
    const m = knownMapping(LINEAR_URL, [
      tool('list_issues', ['assignee']),
      tool('get_issue', ['issue'], ['issue']),
    ]);
    expect(Object.keys(m?.actions ?? {})).toEqual(['listAssigned']);
  });

  it('knows nothing about other addresses', () => {
    expect(knownMapping('https://mcp.example.com/mcp', [tool('list_issues', ['assignee'])])).toBeNull();
  });
});

describe('priorities from tracker servers', () => {
  it('maps names, numbers and objects, keeping the tracker’s own name', () => {
    expect(priorityFrom('P1')).toEqual({ level: 'high', name: 'P1' });
    expect(priorityFrom('Blocker')).toEqual({ level: 'urgent', name: 'Blocker' });
    expect(priorityFrom({ name: 'Lowest', id: '5' })).toEqual({ level: 'low', name: 'Lowest' });
    expect(priorityFrom(3)).toEqual({ level: 'medium', name: 'Medium' });
    expect(priorityFrom({ value: 1, name: 'Urgent' })).toEqual({ level: 'urgent', name: 'Urgent' });
    expect(priorityFrom({ value: 2, name: 'Wichtig' })).toEqual({ level: 'high', name: 'Wichtig' });
  });

  it('gives no priority rather than a guess', () => {
    for (const v of [
      0,
      7,
      'No priority',
      'Someday',
      '',
      null,
      undefined,
      { value: 0, name: 'No priority' },
      [],
    ])
      expect(priorityFrom(v)).toBeUndefined();
  });
});

describe('field changes through a tracker MCP server', () => {
  it("maps Linear's save_issue for title, priority (a number) and assignee, and list_users", async () => {
    const h = await linearHost();
    close.push(h.dispose);
    const t = h.registry.get('tracker', 'mcp-linear-mcp');
    expect([...t.capabilities]).toEqual(expect.arrayContaining(['setTitle', 'setPriority', 'setAssignee']));
    await t.setPriority!('ENG-12', 'high');
    await t.setTitle!('ENG-12', 'Search keeps its place');
    // Linear's user list marks no one as you: the items assigned to you say who you are.
    await t.listAssigned();
    const people = await t.assignees!('ENG');
    expect(people.map((u) => u.id)).toEqual(['user-me', 'user-sam']);
    expect(people[0]!.me).toBe(true);
    expect(people[1]).toMatchObject({ name: 'sam', aliases: ['Sam Rivera'] });
    await t.setAssignee!('ENG-12', 'user-sam');
    await t.setAssignee!('ENG-12', null);
    expect(h.server.edits).toEqual([
      { id: 'ENG-12', priority: 2 },
      { id: 'ENG-12', title: 'Search keeps its place' },
      { id: 'ENG-12', assignee: 'user-sam' },
      { id: 'ENG-12', assignee: null },
    ]);
    const back = await t.getItem('ENG-12');
    expect(back).toMatchObject({
      title: 'Search keeps its place',
      priority: { level: 'high' },
      assignee: null,
    });
  });

  it('offers no field change the server has no tool for', async () => {
    const h = await linearHost(fakeLinearServer({ without: ['list_users'] }));
    close.push(h.dispose);
    const t = h.registry.get('tracker', 'mcp-linear-mcp');
    expect(t.capabilities.has('setAssignee')).toBe(false);
    expect(t.setAssignee).toBeUndefined();
    expect(t.capabilities.has('setTitle')).toBe(true);
  });

  it('maps an update tool for several fields by its schema, priority as a word when it takes text', () => {
    const tools: McpTool[] = [
      {
        name: 'search_issues',
        description: '',
        inputSchema: { type: 'object', properties: { assignee: { type: 'string' } } },
      },
      {
        name: 'get_issue',
        description: '',
        inputSchema: { type: 'object', properties: { key: { type: 'string' } } },
      },
      {
        name: 'update_issue',
        description: '',
        inputSchema: {
          type: 'object',
          properties: {
            key: { type: 'string' },
            summary: { type: 'string' },
            priority: { type: 'string' },
            assignee_id: { type: 'string' },
          },
        },
      },
      { name: 'list_users', description: '', inputSchema: { type: 'object', properties: {} } },
    ];
    const m = heuristicMapping('tracker', tools);
    expect(m.actions.setTitle).toEqual({
      tool: 'update_issue',
      args: { key: '{{key}}', summary: '{{title}}' },
    });
    expect(m.actions.setPriority).toEqual({
      tool: 'update_issue',
      args: { key: '{{key}}', priority: '{{priority}}' },
    });
    expect(m.actions.setAssignee).toEqual({
      tool: 'update_issue',
      args: { key: '{{key}}', assignee_id: '{{assignee}}' },
    });
    expect(m.actions.users).toEqual({ tool: 'list_users', args: {} });
  });
});
