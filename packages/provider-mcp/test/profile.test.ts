/**
 * A server's profile, read from its own tools and resources (WS3): no call to the server and no
 * AI. Fixtures are fake servers shaped like real ones (test/matrix/servers.ts).
 */
import { describe, expect, it } from 'vitest';
import {
  categoryFromTools,
  profileCountText,
  profileInstructions,
  profileOf,
  verbOf,
  wordsOf,
  type McpTool,
} from '../src/index';
import { LINEAR, MATRIX, POSTGRES, RESEND, RESOURCES_ONLY } from './matrix/servers';

const names = (xs: readonly { name: string }[]) => xs.map((x) => x.name);
const opIds = (p: ReturnType<typeof profileOf>) => p.operations.map((o) => o.id);

describe('profileOf', () => {
  it('finds all seven tracker operations of a Linear-shaped server, with reads and writes from their marks', () => {
    const p = profileOf(LINEAR.tools, [], { name: 'Linear' });
    expect(p.category).toBe('tracker');
    expect(p.categoryFrom).toBe('tools');
    for (const id of ['list', 'search', 'read', 'create', 'status', 'projects', 'teams'])
      expect(opIds(p), id).toContain(id);
    const op = (id: string) => p.operations.find((o) => o.id === id)!;
    expect(op('list').tools).toContain('list_issues');
    expect(op('search').tools).toContain('list_issues');
    expect(op('read').tools).toEqual(['get_issue']);
    expect(op('create')).toMatchObject({ tools: ['save_issue'], write: true });
    expect(op('status')).toMatchObject({ tools: ['save_issue'], write: true });
    expect(op('projects').tools).toEqual(['list_projects']);
    expect(op('teams').tools).toEqual(['list_teams']);
    expect(names(p.reads)).toEqual([
      'list_issues',
      'get_issue',
      'list_issue_statuses',
      'list_teams',
      'list_projects',
      'get_workspace',
    ]);
    expect(names(p.writes)).toEqual(['save_issue', 'save_comment', 'delete_comment']);
    expect(p.writes.find((t) => t.name === 'delete_comment')!.destructive).toBe(true);
    expect(p.lookups).toEqual([]);
    // Workspaces, teams and projects, each read through the tool that lists it.
    expect(p.containers).toEqual([
      { label: 'Workspaces', tool: 'get_workspace' },
      { label: 'Teams', tool: 'list_teams' },
      { label: 'Projects', tool: 'list_projects' },
    ]);
    // A dashboard reads lists, never one issue it would have to be given.
    const dash = p.dashboard.map((d) => d.ref);
    expect(dash).toContain('list_issues');
    expect(dash).not.toContain('get_issue');
    expect(dash).not.toContain('save_issue');
    expect(p.dashboard.every((d) => !d.asksFirst)).toBe(true);
  });

  it('follows the server: an extra tool shows up, a missing one takes its operation away', () => {
    const fewer = LINEAR.tools.filter((t) => t.name !== 'list_teams');
    const extra: McpTool = {
      name: 'list_cycles',
      description: 'List the cycles of a team.',
      inputSchema: { type: 'object' },
      annotations: { readOnlyHint: true },
    };
    const p = profileOf([...fewer, extra]);
    expect(opIds(p)).not.toContain('teams');
    expect(p.containers.map((c) => c.label)).not.toContain('Teams');
    expect(names(p.reads)).toContain('list_cycles');
    expect(p.dashboard.map((d) => d.ref)).toContain('list_cycles');
  });

  it('reads an email server: what it sends, and what a dashboard can show', () => {
    const p = profileOf(RESEND.tools, [], { name: 'Resend' });
    expect(p.category).toBe('email');
    expect(opIds(p)).toEqual(['send', 'emails', 'domains', 'audiences', 'broadcasts']);
    expect(p.operations.find((o) => o.id === 'send')).toMatchObject({ tools: ['send-email'], write: true });
    expect(names(p.writes)).toEqual(['send-email', 'create-broadcast', 'remove-contact']);
    // Lists a dashboard can read on its own; a contact list needs its audience, so it isn't one.
    expect(p.dashboard.map((d) => d.ref)).toEqual(['list-emails', 'list-domains', 'list-audiences']);
  });

  it('reads a database server: one unmarked query tool asks first, its schemas are resources', () => {
    const p = profileOf(POSTGRES.tools, POSTGRES.resources, { name: POSTGRES.name });
    expect(p.category).toBe('database');
    expect(opIds(p)).toEqual(['query']);
    expect(p.reads).toEqual([]);
    expect(names(p.lookups)).toEqual(['query']);
    expect(p.dashboard).toEqual([
      { ref: 'query', label: 'Query', kind: 'tool', asksFirst: true },
      {
        ref: 'postgres://127.0.0.1/users/schema',
        label: 'users table schema',
        kind: 'resource',
        asksFirst: false,
      },
      {
        ref: 'postgres://127.0.0.1/orders/schema',
        label: 'orders table schema',
        kind: 'resource',
        asksFirst: false,
      },
    ]);
  });

  it('reads a server with only resources: no tools, its fixed resources are dashboard data', () => {
    const p = profileOf([], RESOURCES_ONLY.resources, { name: RESOURCES_ONLY.name });
    expect(p.counts).toEqual({ tools: 0, reads: 0, writes: 0, lookups: 0, resources: 3 });
    expect(p.operations).toEqual([]);
    expect(p.resources.map((r) => [r.uri, r.dashboard])).toEqual([
      ['handbook://onboarding', true],
      ['handbook://holidays.json', true],
      ['handbook://people/{name}', false],
    ]);
    expect(p.dashboard.map((d) => d.ref)).toEqual(['handbook://onboarding', 'handbook://holidays.json']);
    expect(profileCountText(p)).toBe('0 tools');
  });

  it('calls an unknown server Other, and treats unmarked tools it can’t read as changes', () => {
    const tools: McpTool[] = [
      { name: 'zap', description: '', inputSchema: {} },
      { name: 'doThing', description: '', inputSchema: {} },
      { name: 'x_fetch_v2', description: '', inputSchema: {} },
    ];
    const p = profileOf(tools, [], { name: 'Team scripts' });
    expect(p.category).toBe('other');
    expect(p.categoryFrom).toBe('name');
    expect(names(p.writes)).toEqual(['zap', 'doThing']);
    expect(names(p.lookups)).toEqual(['x_fetch_v2']);
    expect(p.dashboard).toEqual([{ ref: 'x_fetch_v2', label: 'X fetch v2', kind: 'tool', asksFirst: true }]);
  });

  it('goes by the tools, not a misleading name', () => {
    // Named like a tracker, but every tool sends or reads email.
    const p = profileOf(RESEND.tools, [], { name: 'Acme Issue Tracker', description: 'Our tickets helper' });
    expect(p.category).toBe('email');
    expect(p.categoryFrom).toBe('tools');
    // Named like a code host, with Slack's tools.
    const slack = MATRIX.find((s) => s.id === 'slack')!;
    expect(profileOf(slack.tools, [], { name: 'github-helper' }).category).toBe('messaging');
  });

  it('falls back to the name only when the tools say nothing clear', () => {
    const tools: McpTool[] = [{ name: 'run', description: 'Runs it.', inputSchema: {} }];
    expect(categoryFromTools(tools)).toBeNull();
    expect(profileOf(tools, [], { name: 'Sentry' }).category).toBe('observability');
  });

  it('keeps the server’s description and its sign-in', () => {
    const p = profileOf(LINEAR.tools, [], {
      description: 'Linear’s hosted server. It reads and writes issues.',
      signIn: { kind: 'oauth', scopes: ['read', 'write'] },
    });
    expect(p.description).toBe('Linear’s hosted server.');
    expect(p.signIn).toEqual({ kind: 'oauth', secrets: [], scopes: ['read', 'write'] });
  });

  it('never calls a tool marked destructive a read, even when it also says read-only', () => {
    const p = profileOf([
      {
        name: 'purge',
        description: '',
        inputSchema: {},
        annotations: { readOnlyHint: true, destructiveHint: true },
      },
    ]);
    expect(names(p.writes)).toEqual(['purge']);
  });

  it('finds every matrix server’s category and operations', () => {
    for (const s of MATRIX) {
      const p = profileOf(s.tools, s.resources ?? [], { name: s.name });
      expect(p.category, s.id).toBe(s.category);
      for (const op of s.operations) expect(opIds(p), `${s.id} ${op}`).toContain(op);
      const read = 'tool' in s.dashboardRead ? s.dashboardRead.tool : s.dashboardRead.resource;
      expect(
        p.dashboard.map((d) => d.ref),
        s.id,
      ).toContain(read);
    }
  });
});

describe('what agents are told', () => {
  it('names the reads, the lookups and the changes that ask first, as the agent sees them', () => {
    const text = profileInstructions('linear', 'Linear', profileOf(LINEAR.tools));
    expect(text).toMatch(/^Linear \(linear, Tracker\):/);
    expect(text).toMatch(/Only read: mcp__linear__list_issues, mcp__linear__get_issue/);
    expect(text).toMatch(/Change things and ask first: mcp__linear__save_issue, mcp__linear__save_comment/);
    const pg = profileInstructions(
      'postgres',
      'Local Postgres',
      profileOf(POSTGRES.tools, POSTGRES.resources),
    );
    expect(pg).toMatch(/aren't marked read-only, so they ask first: mcp__postgres__query/);
    expect(pg).toMatch(/Resources: postgres:\/\/127\.0\.0\.1\/users\/schema/);
  });
});

describe('words of a tool name', () => {
  it('splits snake, kebab and camel case and finds the verb after a prefix', () => {
    expect(wordsOf('getPullRequests')).toEqual(['get', 'pull', 'requests']);
    expect(wordsOf('send-email')).toEqual(['send', 'email']);
    expect(verbOf('jira_transition_issue')).toBe('transition');
    expect(verbOf('slack_post_message')).toBe('post');
    expect(verbOf('zap')).toBeNull();
  });
});
