/**
 * A fake tracker MCP server shaped like Linear's hosted one, for tests and offline runs. It runs
 * in memory; nothing reaches Linear.
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';

export interface FakeLinearIssue {
  id: string;
  title: string;
  status: string;
  assignee: string;
  team: string;
  project?: string;
  description?: string;
  updatedAt?: string;
  /** Linear's priority number: 0 none, 1 urgent … 4 low. */
  priority?: number;
}
const PRIORITY_NAMES = ['No priority', 'Urgent', 'High', 'Medium', 'Low'];

const LINEAR_STATES = [
  { id: 'st-backlog', type: 'backlog', name: 'Backlog' },
  { id: 'st-todo', type: 'unstarted', name: 'Todo' },
  { id: 'st-progress', type: 'started', name: 'In Progress' },
  { id: 'st-review', type: 'started', name: 'In Review' },
  { id: 'st-done', type: 'completed', name: 'Done' },
  { id: 'st-canceled', type: 'canceled', name: 'Canceled' },
];

/** Issues the fake server starts with: two assigned to you, one to someone else. */
export const FAKE_LINEAR_ISSUES: FakeLinearIssue[] = [
  {
    id: 'ENG-12',
    title: 'Search results jump when filters load',
    status: 'Todo',
    assignee: 'me',
    team: 'Engineering',
    project: 'Search',
    description: 'The list moves down after the first paint.',
    updatedAt: '2026-11-05T10:00:00.000Z',
    priority: 2,
  },
  {
    id: 'ENG-14',
    title: 'Retry webhooks that time out',
    status: 'In Progress',
    assignee: 'me',
    team: 'Engineering',
    updatedAt: '2026-11-04T10:00:00.000Z',
  },
  {
    id: 'ENG-15',
    title: 'Someone else’s issue',
    status: 'Todo',
    assignee: 'sam',
    team: 'Engineering',
  },
];

const json = (value: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(value) }] });

/**
 * The same tool names and arguments as Linear's hosted server (`list_issues` with
 * `assignee: "me"`, `get_issue`, `save_comment`, `list_issue_statuses` per team, `save_issue`
 * with `state`), with results shaped like its answers: issues show only the status name, and
 * statuses are listed with ids. `save_issue` takes a state name or id.
 */
export function fakeLinearServer(
  options: {
    issues?: FakeLinearIssue[];
    /** Tools it doesn't list. */
    without?: string[];
    /** The workspace its links point into (`acme`). */
    workspace?: string;
  } = {},
): (() => McpServer) & {
  issues: FakeLinearIssue[];
  comments: { id: string; key: string; body: string }[];
  /** The `state` each `save_issue` call passed. */
  moves: string[];
  /** Every `save_issue` call's arguments that changed a field (title, priority, assignee). */
  edits: Record<string, unknown>[];
} {
  const issues = options.issues ?? FAKE_LINEAR_ISSUES.map((i) => ({ ...i }));
  const comments: { id: string; key: string; body: string }[] = [];
  let commentSeq = 0;
  const moves: string[] = [];
  const edits: Record<string, unknown>[] = [];
  const teams = [{ id: 'team-eng', key: 'ENG', name: 'Engineering' }];
  // Like Linear's list_users: a full name and a handle, and no mark on who you are.
  const users = [
    { id: 'user-me', name: 'You', displayName: 'you', email: 'you@example.invalid', isActive: true },
    { id: 'user-sam', name: 'Sam Rivera', displayName: 'sam', email: 'sam@example.invalid', isActive: true },
  ];
  /** The value `save_issue` takes for an assignee ("me", a name, an email or an id) as a name. */
  const assigneeFrom = (v: string) => {
    if (v === 'me') return 'me';
    const u = users.find((x) => [x.id, x.name, x.displayName, x.email].includes(v));
    if (!u) throw new Error(`User not found: ${v}`);
    return u.id === 'user-me' ? 'me' : u.displayName;
  };
  const teamOf = (v: string) =>
    teams.find((t) => [t.id, t.key, t.name].some((x) => x.toLowerCase() === v.toLowerCase()));
  const shape = (i: FakeLinearIssue) => {
    const state = LINEAR_STATES.find((s) => s.name === i.status)!;
    return {
      id: i.id,
      uuid: `uuid-${i.id}`,
      title: i.title,
      url: `https://linear.app/${options.workspace ?? 'acme'}/issue/${i.id}/${i.title.toLowerCase().replace(/\W+/g, '-')}`,
      createdAt: '2026-11-01T00:00:00.000Z',
      updatedAt: i.updatedAt ?? '2026-11-01T00:00:00.000Z',
      status: i.status,
      statusType: state.type,
      priority: { value: i.priority ?? 0, name: PRIORITY_NAMES[i.priority ?? 0] },
      labels: [],
      assignee: i.assignee === 'nobody' ? null : i.assignee === 'me' ? 'You' : i.assignee,
      assigneeId:
        i.assignee === 'me' ? 'user-me' : (users.find((u) => u.displayName === i.assignee)?.id ?? null),
      project: i.project ?? null,
      team: i.team,
      teamId: 'team-eng',
    };
  };
  const find = (id: string) => {
    const issue = issues.find((i) => i.id.toLowerCase() === id.toLowerCase());
    if (!issue) throw new Error('Entity not found: Issue - Could not find referenced Issue.');
    return issue;
  };
  const factory = () => {
    const real = new McpServer({ name: 'fake-linear', version: '1.0.0' });
    const without = new Set(options.without ?? []);
    const server = {
      registerTool: ((name: string, ...rest: unknown[]) =>
        without.has(name)
          ? undefined
          : (real.registerTool as (...a: unknown[]) => unknown)(name, ...rest)) as McpServer['registerTool'],
    };
    server.registerTool(
      'list_issues',
      {
        description: 'List issues in the user’s Linear workspace. For issues assigned to me, use "me".',
        inputSchema: {
          assignee: z.string().nullable().optional(),
          team: z.string().optional(),
          project: z.string().optional(),
          limit: z.number().optional(),
          cursor: z.string().optional(),
        },
      },
      ({ assignee, team }) =>
        json({
          issues: issues
            .filter((i) => !assignee || i.assignee === assignee)
            .filter((i) => !team || teamOf(team)?.name === i.team)
            .map(shape),
          hasNextPage: false,
        }),
    );
    server.registerTool(
      'get_issue',
      { description: 'Retrieve detailed information about an issue by ID.', inputSchema: { id: z.string() } },
      ({ id }) => {
        // Like Linear's: no comments here, list_comments reads them.
        const issue = find(id);
        return json({ ...shape(issue), description: issue.description ?? '' });
      },
    );
    server.registerTool(
      'list_comments',
      {
        description: 'List comments on a Linear issue.',
        inputSchema: { issueId: z.string().optional(), limit: z.number().optional() },
      },
      ({ issueId }) => {
        const issue = find(issueId ?? '');
        return json({
          comments: comments
            .filter((c) => c.key === issue.id)
            .map((c) => ({
              id: c.id,
              body: c.body,
              author: { id: 'user-me', name: 'You' },
              createdAt: '2026-11-05T12:00:00.000Z',
            })),
          hasNextPage: false,
        });
      },
    );
    server.registerTool(
      'delete_comment',
      { description: 'Delete a Linear comment.', inputSchema: { id: z.string() } },
      ({ id }) => {
        const at = comments.findIndex((c) => c.id === id);
        if (at < 0) throw new Error('Entity not found: Comment');
        comments.splice(at, 1);
        return json({ success: true });
      },
    );
    server.registerTool(
      'save_comment',
      {
        description: 'Create or update a comment on a Linear issue.',
        inputSchema: { body: z.string(), issueId: z.string().optional(), id: z.string().optional() },
      },
      ({ body, issueId }) => {
        const issue = find(issueId ?? '');
        const comment = { id: `c${++commentSeq}`, key: issue.id, body };
        comments.push(comment);
        return json({ id: comment.id, body });
      },
    );
    server.registerTool(
      'list_issue_statuses',
      { description: 'List available issue statuses in a Linear team', inputSchema: { team: z.string() } },
      ({ team }) => {
        if (!teamOf(team)) throw new Error(`Team not found: ${team}`);
        return json(LINEAR_STATES);
      },
    );
    server.registerTool(
      'save_issue',
      {
        description: 'Create or update a Linear issue.',
        inputSchema: {
          id: z.string().optional(),
          title: z.string().optional(),
          description: z.string().optional(),
          state: z.string().optional(),
          team: z.string().optional(),
          priority: z.number().int().min(0).max(4).optional(),
          assignee: z.string().nullable().optional(),
        },
      },
      ({ id, title, description, state, team, priority, assignee }) => {
        // No id: a new issue, in a team (Linear's server asks for one).
        if (!id) {
          const t = teamOf(team ?? '');
          if (!t || !title) throw new Error('A new issue needs a title and a team.');
          const created: FakeLinearIssue = {
            id: `${t.key}-${issues.length + 100}`,
            title,
            status: 'Backlog',
            assignee: 'nobody',
            team: t.name,
            ...(description ? { description } : {}),
          };
          issues.push(created);
          return json(shape(created));
        }
        const issue = find(id);
        if (title !== undefined || priority !== undefined || assignee !== undefined) {
          edits.push({
            id,
            ...(title !== undefined ? { title } : {}),
            ...(priority !== undefined ? { priority } : {}),
            ...(assignee !== undefined ? { assignee } : {}),
          });
          if (assignee !== undefined) issue.assignee = assignee === null ? 'nobody' : assigneeFrom(assignee);
          if (title !== undefined) issue.title = title;
          if (priority !== undefined) issue.priority = priority;
        }
        if (state) {
          moves.push(state);
          const s = LINEAR_STATES.find((x) => x.id === state || x.name.toLowerCase() === state.toLowerCase());
          if (!s) throw new Error(`State not found: ${state}`);
          issue.status = s.name;
        }
        return json(shape(issue));
      },
    );
    server.registerTool(
      'list_teams',
      { description: 'List teams in the user’s Linear workspace', inputSchema: {} },
      () => json(teams),
    );
    server.registerTool(
      'list_users',
      {
        description: 'List users in the user’s Linear workspace, or in one team',
        inputSchema: { team: z.string().optional(), query: z.string().optional() },
      },
      () => json(users),
    );
    server.registerTool(
      'list_projects',
      { description: 'List projects in the user’s Linear workspace', inputSchema: {} },
      () => json([{ id: 'proj-search', name: 'Search' }]),
    );
    return real;
  };
  return Object.assign(factory, { issues, comments, moves, edits });
}
