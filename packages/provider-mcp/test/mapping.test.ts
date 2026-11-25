import { openDatabase } from '@strukt/db';
import { memorySecretStore, ProviderRegistry, type SmallModelProvider } from '@strukt/providers';
import { afterEach, describe, expect, it } from 'vitest';
import {
  checkMapping,
  createMcpHost,
  fitOf,
  guessCategory,
  heuristicMapping,
  proposeMapping,
  type McpTool,
} from '../src/index';
import { fakeTrackerServer, memoryConnector } from '../src/testing';

const close: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const c of close.splice(0)) await c();
});

async function jiraHost(small?: SmallModelProvider) {
  const database = openDatabase({ file: ':memory:' });
  const registry = new ProviderRegistry();
  const tracker = fakeTrackerServer({ token: 'tok' });
  const host = createMcpHost(database, {
    secrets: memorySecretStore(),
    connector: memoryConnector({ 'jira-mcp': tracker }),
    registry,
    ...(small ? { smallModel: () => small } : {}),
  });
  close.push(async () => {
    await host.close();
    database.close();
  });
  await host.add({
    id: 'jira',
    displayName: 'Jira',
    config: { transport: 'stdio', command: 'npx', args: ['-y', 'jira-mcp'], secretEnv: ['JIRA_API_TOKEN'] },
    secrets: { JIRA_API_TOKEN: 'tok' },
    confirmed: true,
  });
  return { database, registry, tracker, host };
}

const smallModel = (answer: unknown): SmallModelProvider & { prompts: string[] } => {
  const prompts: string[] = [];
  return {
    id: 'fake-small',
    displayName: 'Fake small',
    model: 'fake',
    prompts,
    async complete(req) {
      prompts.push(req.prompt);
      return {
        text: typeof answer === 'string' ? answer : JSON.stringify(answer),
        model: 'fake',
        usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      };
    },
  };
};

describe('category mapping', () => {
  it('maps a Jira-like server onto the tracker actions by name, with argument templates', async () => {
    const { host } = await jiraHost();
    const tools = host.tools({ id: 'jira' });
    const mapping = heuristicMapping('tracker', tools);
    expect(mapping.actions).toEqual({
      listAssigned: {
        tool: 'jira_search',
        args: { jql: 'assignee = currentUser() AND statusCategory != Done ORDER BY updated DESC' },
      },
      getItem: { tool: 'jira_get_issue', args: { issue_key: '{{key}}' } },
      comment: { tool: 'jira_add_comment', args: { issue_key: '{{key}}', comment: '{{body}}' } },
      statuses: { tool: 'jira_get_transitions', args: { issue_key: '{{key}}' } },
      setStatus: {
        tool: 'jira_transition_issue',
        args: { issue_key: '{{key}}', transition_id: '{{statusId}}' },
      },
      // Where new items can go. The server has no create tool, so Create ticket isn't offered.
      containers: { tool: 'jira_get_all_projects', args: {} },
    });
    // Extras are used when there, never counted: a server without them still fits fully.
    expect(fitOf(mapping)).toEqual({ found: 5, total: 5, label: '5 of 5 tracker actions', usable: true });
    expect(checkMapping(mapping, tools)).toEqual([]);
  });

  it('counts fit as the actions it found', () => {
    const tools: McpTool[] = [
      { name: 'list_my_issues', description: '', inputSchema: { type: 'object', properties: {} } },
      { name: 'get_issue', description: '', inputSchema: { type: 'object', properties: { id: {} } } },
    ];
    const mapping = heuristicMapping('tracker', tools);
    expect(fitOf(mapping).label).toBe('2 of 5 tracker actions');
  });

  it('takes the small model’s checked suggestions and keeps the heuristics for the rest', async () => {
    const { host } = await jiraHost();
    const tools = host.tools({ id: 'jira' }).filter((t) => t.name !== 'jira_search');
    const small = smallModel({
      actions: {
        // A tool that exists, with arguments its schema has: used.
        listAssigned: { tool: 'jira_get_all_projects', args: {} },
        // A tool that doesn't exist: refused.
        comment: { tool: 'jira_comment_everything', args: {} },
      },
    });
    const proposal = await proposeMapping('tracker', tools, small);
    expect(proposal.mapping.actions.listAssigned).toEqual({ tool: 'jira_get_all_projects', args: {} });
    expect(proposal.sources).toMatchObject({
      listAssigned: 'model',
      comment: 'heuristic',
      getItem: 'heuristic',
    });
    expect(proposal.mapping.actions.comment?.tool).toBe('jira_add_comment');
    expect(proposal.modelNote).toMatch(/1 of the small model/);
    expect(small.prompts[0]).toContain('jira_get_issue');
  });

  it('falls back to the heuristics when the small model answers nonsense', async () => {
    const { host } = await jiraHost();
    const proposal = await proposeMapping('tracker', host.tools({ id: 'jira' }), smallModel('not json'));
    expect(proposal.fit.found).toBe(5);
    expect(proposal.modelNote).toMatch(/couldn’t help/);
  });

  it('refuses a mapping onto tools the server lacks or with placeholders the action has not', async () => {
    const { host } = await jiraHost();
    expect(() =>
      host.confirmMapping({
        id: 'jira',
        mapping: { category: 'tracker', actions: { getItem: { tool: 'nope', args: {} } } },
        confirmed: true,
      }),
    ).toThrow(/no tool called nope/);
    expect(() =>
      host.confirmMapping({
        id: 'jira',
        mapping: {
          category: 'tracker',
          actions: { getItem: { tool: 'jira_get_issue', args: { issue_key: '{{body}}' } } },
        },
        confirmed: true,
      }),
    ).toThrow(/no \{\{body\}\}/);
  });

  it('guesses a category from the name', () => {
    expect(guessCategory('io.github.example/bitbucket-mcp Pull requests')).toBe('code_host');
    expect(guessCategory('Resend email')).toBe('email');
    expect(guessCategory('Jira')).toBe('tracker');
    expect(guessCategory('Weather')).toBe('other');
  });
});

describe('a mapped tracker', () => {
  it('becomes a Community tracker provider that lists, reads, comments and moves items', async () => {
    const { host, registry, tracker } = await jiraHost();
    const proposal = await host.propose({ id: 'jira', category: 'tracker' });
    const view = host.confirmMapping({ id: 'jira', mapping: proposal.mapping, confirmed: true });
    expect(view).toMatchObject({ category: 'tracker', providerId: 'mcp-jira', tested: false });
    expect(view.mapping?.fit.label).toBe('5 of 5 tracker actions');
    expect(registry.manifest('tracker', 'mcp-jira')).toMatchObject({
      tested: false,
      description: 'MCP server, Tracker',
    });

    const provider = registry.get('tracker', 'mcp-jira');
    const items = await provider.listAssigned();
    expect(items.map((i) => [i.ref.key, i.title, i.status.type, i.container])).toEqual([
      ['SUP-7', 'Checkout button overlaps the footer on small screens', 'todo', 'SUP'],
      ['SUP-9', 'Password reset email has the wrong link', 'started', 'SUP'],
    ]);
    expect(items[0]!.ref.url).toBe('https://acme.atlassian.example/browse/SUP-7');
    const detail = await provider.getItem('SUP-7');
    expect(detail.description).toBe('Seen on 360 px wide phones.');
    await provider.comment('SUP-7', 'On it.');
    expect(tracker.comments).toEqual([{ key: 'SUP-7', body: 'On it.' }]);
    const statuses = await provider.statuses('SUP');
    expect(statuses.map((s) => [s.id, s.name, s.type])).toEqual([
      ['To Do', 'To Do', 'todo'],
      ['In Progress', 'In Progress', 'started'],
      ['In Review', 'In Review', 'review'],
      ['Done', 'Done', 'done'],
    ]);
    // A status is known by its name; the move takes the transition the tracker lists for it.
    await provider.setStatus('SUP-7', 'In Review');
    expect((await provider.getItem('SUP-7')).status).toMatchObject({ id: 'In Review', type: 'review' });
    // A transition id given as it is still moves.
    await provider.setStatus('SUP-7', '41');
    expect((await provider.getItem('SUP-7')).status.name).toBe('Done');
    expect(provider.capabilities.has('setStatus')).toBe(true);
    expect(provider.parseKey('see SUP-7 please')).toBe('SUP-7');

    // Turned off or removed, it leaves the registry.
    await host.setEnabled({ id: 'jira', enabled: false });
    expect(registry.find('tracker', 'mcp-jira')).toBeUndefined();
    await host.setEnabled({ id: 'jira', enabled: true });
    expect(registry.find('tracker', 'mcp-jira')).toBeDefined();
    await host.remove({ id: 'jira' });
    expect(registry.find('tracker', 'mcp-jira')).toBeUndefined();
  });
});
