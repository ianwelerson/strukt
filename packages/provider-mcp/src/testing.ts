/**
 * Fakes for tests and for running the app offline: MCP servers in memory, reached through the
 * real MCP client over a linked in-memory transport. Nothing is spawned and no network is used.
 */
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { connectTransport, McpConnectError, type McpConnector, type McpTarget } from './connect';

export type FakeServerFactory = (target: McpTarget) => McpServer | Server;

export { fakeLinearServer, FAKE_LINEAR_ISSUES, type FakeLinearIssue } from './fakeLinear';

/**
 * A connector that serves each target from an in-memory server, picked by the stdio command's
 * last argument (`npx -y jira-mcp` → `jira-mcp`), the command itself, or the URL. Every target it
 * was asked for is kept in `targets` (with secrets filled in), so tests can check them.
 */
export function memoryConnector(servers: Record<string, FakeServerFactory>): McpConnector & {
  targets: McpTarget[];
} {
  const targets: McpTarget[] = [];
  const connector = async (target: McpTarget) => {
    targets.push(target);
    const keys =
      target.transport === 'stdio'
        ? [...[...target.args].reverse().map((a) => a.replace(/@[\d.]+$/, '')), target.command]
        : [target.url];
    const factory = keys.map((k) => servers[k]).find(Boolean);
    if (!factory) throw new McpConnectError('The server didn’t answer: nothing serves it.', 'failed');
    const server = factory(target);
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await server.connect(serverSide);
    return connectTransport(clientSide, target);
  };
  return Object.assign(connector, { targets });
}

export interface FakeIssue {
  key: string;
  summary: string;
  status: string;
  category: 'new' | 'indeterminate' | 'done';
  assignee: string;
  description?: string;
  labels?: string[];
  updated?: string;
  /** The tracker's priority name ("Highest" … "Lowest"). */
  priority?: string;
}

/** Issues the fake tracker server starts with: two assigned to you, one to someone else. */
export const FAKE_ISSUES: FakeIssue[] = [
  {
    key: 'SUP-7',
    summary: 'Checkout button overlaps the footer on small screens',
    status: 'To Do',
    category: 'new',
    assignee: 'me',
    description: 'Seen on 360 px wide phones.',
    labels: ['web'],
    updated: '2026-11-04T10:00:00.000Z',
    priority: 'High',
  },
  {
    key: 'SUP-9',
    summary: 'Password reset email has the wrong link',
    status: 'In Progress',
    category: 'indeterminate',
    assignee: 'me',
    updated: '2026-11-03T09:00:00.000Z',
    priority: 'Highest',
  },
  {
    key: 'SUP-11',
    summary: 'Somebody else’s issue',
    status: 'To Do',
    category: 'new',
    assignee: 'sam',
    updated: '2026-11-02T09:00:00.000Z',
  },
];

const TRANSITIONS = [
  { id: '11', name: 'To Do', to: { name: 'To Do', statusCategory: { key: 'new' } } },
  { id: '21', name: 'In Progress', to: { name: 'In Progress', statusCategory: { key: 'indeterminate' } } },
  { id: '31', name: 'In Review', to: { name: 'In Review', statusCategory: { key: 'indeterminate' } } },
  { id: '41', name: 'Done', to: { name: 'Done', statusCategory: { key: 'done' } } },
];

const json = (value: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(value) }] });

/**
 * A tracker MCP server shaped like a typical Jira one: search with JQL, get, comment, list
 * transitions and transition. Plus tools no tracker action uses. `token` is the API token it
 * accepts (from `JIRA_API_TOKEN` or an Authorization header); a wrong one fails every call.
 */
export function fakeTrackerServer(
  options: { issues?: FakeIssue[]; token?: string; base?: string } = {},
): FakeServerFactory & { issues: FakeIssue[]; comments: { key: string; body: string }[] } {
  const issues = options.issues ?? FAKE_ISSUES.map((i) => ({ ...i }));
  const comments: { key: string; body: string }[] = [];
  const base = options.base ?? 'https://acme.atlassian.example';
  const factory = (target: McpTarget) => {
    const given =
      target.transport === 'stdio'
        ? target.env.JIRA_API_TOKEN
        : target.headers.Authorization?.replace(/^Bearer /, '');
    const server = new McpServer({ name: 'fake-jira', version: '1.0.0' });
    const guard = () => {
      if (options.token && given !== options.token) throw new Error('401 Unauthorized');
    };
    const shape = (i: FakeIssue) => ({
      key: i.key,
      self: `${base}/rest/api/2/issue/${i.key}`,
      fields: {
        summary: i.summary,
        status: { name: i.status, statusCategory: { key: i.category } },
        labels: i.labels ?? [],
        updated: i.updated ?? '2026-11-01T00:00:00.000Z',
        description: i.description ?? '',
        ...(i.priority ? { priority: { id: String(i.priority.length), name: i.priority } } : {}),
      },
    });
    const find = (key: string) => {
      const issue = issues.find((i) => i.key === key);
      if (!issue) throw new Error(`Issue ${key} does not exist`);
      return issue;
    };
    server.registerTool(
      'jira_search',
      {
        description: 'Search Jira issues with JQL.',
        inputSchema: { jql: z.string(), limit: z.number().optional() },
      },
      ({ jql }) => {
        guard();
        const mine = /assignee\s*=\s*currentUser\(\)/i.test(jql);
        return json({ issues: issues.filter((i) => !mine || i.assignee === 'me').map(shape) });
      },
    );
    server.registerTool(
      'jira_get_issue',
      { description: 'Get one Jira issue by its key.', inputSchema: { issue_key: z.string() } },
      ({ issue_key }) => {
        guard();
        const issue = find(issue_key);
        return json({
          ...shape(issue),
          comments: comments
            .filter((c) => c.key === issue_key)
            .map((c, n) => ({
              id: String(n + 1),
              author: 'me',
              body: c.body,
              created: '2026-11-04T12:00:00.000Z',
            })),
        });
      },
    );
    server.registerTool(
      'jira_add_comment',
      {
        description: 'Add a comment to an issue.',
        inputSchema: { issue_key: z.string(), comment: z.string() },
      },
      ({ issue_key, comment }) => {
        guard();
        find(issue_key);
        comments.push({ key: issue_key, body: comment });
        return json({ ok: true });
      },
    );
    server.registerTool(
      'jira_get_transitions',
      { description: 'List the transitions available for an issue.', inputSchema: { issue_key: z.string() } },
      ({ issue_key }) => {
        guard();
        find(issue_key);
        return json({ transitions: TRANSITIONS });
      },
    );
    server.registerTool(
      'jira_transition_issue',
      {
        description: 'Move an issue to another status with a transition.',
        inputSchema: { issue_key: z.string(), transition_id: z.string() },
      },
      ({ issue_key, transition_id }) => {
        guard();
        const issue = find(issue_key);
        const t = TRANSITIONS.find((x) => x.id === transition_id);
        if (!t) throw new Error(`No transition ${transition_id}`);
        issue.status = t.to.name;
        issue.category = t.to.statusCategory.key as FakeIssue['category'];
        return json({ ok: true });
      },
    );
    server.registerTool(
      'jira_get_all_projects',
      { description: 'Get all Jira projects you can see.', inputSchema: {} },
      () => json({ projects: [{ key: 'SUP', name: 'Support' }] }),
    );
    server.registerTool(
      'confluence_search',
      { description: 'Search Confluence pages.', inputSchema: { query: z.string() } },
      () => json({ results: [] }),
    );
    return server;
  };
  return Object.assign(factory, { issues, comments });
}

/** One tool of `fakeToolsServer`: its annotations, and the text it answers with. */
export interface FakeTool {
  name: string;
  annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean };
  /** Answers with this text; `args` are the call's arguments. */
  answer: (args: Record<string, unknown>) => string;
}

/** One resource of `fakeToolsServer`: its URI, its type and the text it reads as. */
export interface FakeResource {
  uri: string;
  mimeType?: string;
  read: () => string;
}

/**
 * A server with the given tools, each taking any arguments, and resources (dashboards'
 * refresh tests).
 */
export function fakeToolsServer(tools: FakeTool[], resources: FakeResource[] = []): FakeServerFactory {
  return () => {
    const server = new McpServer({ name: 'fake-tools', version: '1.0.0' });
    for (const r of resources)
      server.registerResource(r.uri, r.uri, r.mimeType ? { mimeType: r.mimeType } : {}, async () => ({
        contents: [{ uri: r.uri, ...(r.mimeType ? { mimeType: r.mimeType } : {}), text: r.read() }],
      }));
    for (const t of tools)
      server.registerTool(
        t.name,
        {
          description: `Fake ${t.name}.`,
          inputSchema: { since: z.string().optional(), id: z.string().optional() },
          ...(t.annotations ? { annotations: t.annotations } : {}),
        },
        (args) => ({ content: [{ type: 'text' as const, text: t.answer(args as Record<string, unknown>) }] }),
      );
    return server;
  };
}
export * from './api/fake';
