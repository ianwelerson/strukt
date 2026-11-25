/**
 * What it gives you, on the one server card: the profile in every server state with nothing
 * left as `undefined`, the next actions, and Make a dashboard right after connect opening the
 * builder at the pick with that server.
 */
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { McpServerCard } from '../src/mcp/McpServerCard';
import { markJustConnected, useJustConnected } from '../src/mcp/justConnected';
import { stepOf } from '../src/project/dashboards/Builder';
import { useBuilderRequest } from '../src/project/dashboards/withAi';
import type { McpProfileView, McpServerView, ProjectServerView } from '../src/work/mcpTypes';

const original = window.strukt;
afterEach(() => {
  window.strukt = original;
  useJustConnected.setState({ ids: [] });
  useBuilderRequest.setState({ request: null });
});

const tool = (name: string, kind: 'read' | 'write' | 'lookup') => ({
  name,
  label: name,
  description: '',
  kind,
  destructive: false,
  required: [],
});

const PROFILE: McpProfileView = {
  id: 'linear',
  displayName: 'Linear',
  title: 'Linear MCP',
  checkedAt: 1,
  category: 'tracker',
  categoryFrom: 'tools',
  description: 'Issues, projects and teams in your workspace.',
  reads: [
    'list_issues',
    'get_issue',
    'list_teams',
    'list_projects',
    'get_workspace',
    'list_issue_statuses',
  ].map((n) => tool(n, 'read')),
  writes: [tool('save_issue', 'write'), tool('save_comment', 'write')],
  lookups: [tool('find_user', 'lookup')],
  operations: [
    { id: 'list', label: 'List issues', tools: ['list_issues'], write: false },
    { id: 'search', label: 'Search issues', tools: ['list_issues'], write: false },
    { id: 'read', label: 'Read an issue’s details', tools: ['get_issue'], write: false },
    { id: 'create', label: 'Create issues', tools: ['save_issue'], write: true },
    { id: 'status', label: 'Update an issue’s status', tools: ['save_issue'], write: true },
    { id: 'projects', label: 'See projects', tools: ['list_projects'], write: false },
    { id: 'teams', label: 'See teams', tools: ['list_teams'], write: false },
  ],
  containers: [
    { label: 'Workspaces', tool: 'get_workspace' },
    { label: 'Teams', tool: 'list_teams' },
    { label: 'Projects', tool: 'list_projects' },
  ],
  dashboard: [{ ref: 'list_issues', label: 'List issues', kind: 'tool', asksFirst: false }],
  resources: [],
  signIn: { kind: 'oauth', secrets: [], scopes: ['read', 'write'] },
  counts: { tools: 9, reads: 6, writes: 2, lookups: 1, resources: 0 },
};

const BASE: McpServerView = {
  id: 'linear',
  displayName: 'Linear',
  source: 'manual',
  registryName: null,
  transport: 'http',
  command: 'https://mcp.linear.example/mcp',
  env: [],
  category: 'tracker',
  enabled: true,
  status: 'connected',
  error: null,
  checkedAt: 1,
  tools: PROFILE.reads.map((t) => t.name),
  suggestedCategory: 'tracker',
  mapping: null,
  providerId: null,
  tested: false,
  confirmedAt: 1,
  oauth: true,
  readOnlyTools: 6,
  resources: 0,
};

function bridge(profile: McpProfileView = PROFILE) {
  const query = vi.fn(async (path: string) => {
    if (path === 'mcp.profile') return profile;
    return [];
  });
  const write = vi.fn(async () => ({}));
  window.strukt = { query, write } as unknown as typeof window.strukt;
  return { query, write };
}

const STATES: [string, Partial<McpServerView & ProjectServerView>, string][] = [
  ['connected', {}, 'Connected'],
  ['needs a sign-in', { status: 'needs_auth', error: null }, 'Needs a sign-in'],
  [
    'needs its key',
    {
      status: 'needs_auth',
      oauth: false,
      env: [{ name: 'LINEAR_API_KEY', value: null, secret: true }],
      error: 'Linear needs LINEAR_API_KEY before it starts. Add it in the server’s settings.',
    },
    'Needs its API key',
  ],
  ['not answering', { status: 'failed', error: 'The server didn’t answer: timeout' }, 'Not answering'],
  ['not checked yet', { status: 'unchecked', checkedAt: null }, 'Not checked yet'],
  ['turned off', { enabled: false }, 'Turned off'],
  ['off for a project', { from: 'app', off: true, repoState: 'ok' }, 'Off for web'],
  [
    'changed in the repo',
    { from: 'repo', off: false, repoState: 'changed', repoKey: 'linear' },
    'Changed in the repo',
  ],
];

describe('What it gives you', () => {
  it.each(STATES)('shows the profile when the server is %s, with no undefined', async (_n, change, label) => {
    bridge();
    const server = { ...BASE, ...change } as McpServerView;
    const projectProps = 'from' in change ? { projectId: 'p1', projectName: 'web' } : {};
    const { container } = render(<McpServerCard server={server} onChanged={() => {}} {...projectProps} />);
    expect(screen.getAllByText(label).length).toBeGreaterThan(0);
    expect(container.textContent).not.toMatch(/undefined|NaN|\[object Object\]/);
    // The card stays small: its profile opens in a dialog.
    await userEvent.click(screen.getByRole('button', { name: /What it gives you/ }));
    const dialog = await screen.findByRole('dialog');
    const ops = await within(dialog).findByLabelText('What it lets you do');
    for (const want of [
      'List issues',
      'Search issues',
      'Read an issue’s details',
      'Create issues',
      'Update an issue’s status',
      'See projects',
      'See teams',
    ])
      expect(within(ops).getByText(want)).toBeTruthy();
    const text = dialog.textContent ?? '';
    for (const want of [
      'Tracker, from its tools',
      'Issues, projects and teams in your workspace.',
      'Only reads (6)',
      'Changes, asks first (2)',
      'Not marked, asks first (1)',
      'Workspaces, Teams, Projects',
      'list_issues',
      'Scopes it granted: read, write.',
      'Map to a kind',
      'Use in a chat',
    ])
      expect(text, want).toContain(want);
    expect(text).not.toMatch(/undefined|NaN|\[object Object\]/);
    const ready = label === 'Connected';
    expect(text).toContain(ready ? 'Nothing more to set up' : 'first to use them');
    // Next actions: Map to a kind beside the category, Use in a chat in the dialog's footer.
    expect(
      (within(dialog).getByRole('button', { name: 'Use in a chat' }) as HTMLButtonElement).disabled,
    ).toBe(!ready);
    // It closes with the X in its corner, as other dialogs that show something.
    expect(within(dialog).getByRole('button', { name: 'Close' })).toBeTruthy();
    const dash = within(container)
      .getAllByRole('button', { name: 'Make a dashboard', hidden: true })
      .at(-1) as HTMLButtonElement;
    expect(dash.disabled).toBe(!ready);
  });

  it('says plainly what a server with only resources gives', async () => {
    bridge({
      ...PROFILE,
      category: 'other',
      categoryFrom: 'name',
      description: null,
      reads: [],
      writes: [],
      lookups: [],
      operations: [],
      containers: [],
      dashboard: [{ ref: 'handbook://holidays.json', label: 'Holidays', kind: 'resource', asksFirst: false }],
      resources: [{ kind: 'resource', uri: 'handbook://holidays.json', name: 'Holidays', dashboard: true }],
      signIn: { kind: 'none', secrets: [], scopes: [] },
      counts: { tools: 0, reads: 0, writes: 0, lookups: 0, resources: 1 },
    });
    render(<McpServerCard server={{ ...BASE, tools: [] }} onChanged={() => {}} />);
    await userEvent.click(screen.getByRole('button', { name: /What it gives you/ }));
    await screen.findByText('Other, from its name');
    const text = screen.getByRole('dialog').textContent ?? '';
    expect(text).toContain('1 resource');
    expect(text).toContain('Holidays');
    expect(text).toContain('No sign-in.');
    expect(text).not.toMatch(/undefined|NaN/);
  });

  it('opens right after connect and makes a dashboard from that server, at the pick', async () => {
    bridge();
    markJustConnected('linear');
    render(<McpServerCard server={BASE} onChanged={() => {}} projectId="p1" projectName="web" />);
    expect(screen.getByText('Connected just now. See what it gives you below.')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: /What it gives you/ }));
    const banner = await screen.findByText('Connected. It has data a dashboard can show.');
    await userEvent.click(within(banner.parentElement!).getByRole('button', { name: 'Make a dashboard' }));
    await waitFor(() =>
      expect(useBuilderRequest.getState().request).toMatchObject({ projectId: 'p1', serverId: 'linear' }),
    );
    expect(useJustConnected.getState().ids).toEqual([]);
    // The builder opened from a server starts at the pick, unless the server needs setting up.
    expect(stepOf(null, true)).toBe('pick');
    expect(stepOf(null)).toBe('servers');
  });

  it('offers no dashboard right after connect when the server has nothing a dashboard can read', async () => {
    bridge({ ...PROFILE, dashboard: [] });
    markJustConnected('linear');
    render(<McpServerCard server={BASE} onChanged={() => {}} />);
    await userEvent.click(screen.getByRole('button', { name: /What it gives you/ }));
    await screen.findByLabelText('What it lets you do');
    const dialog = screen.getByRole('dialog');
    expect(dialog.textContent).not.toContain('Connected. It has data');
    expect(dialog.textContent).toContain('Nothing a dashboard can read');
  });
});

describe('who publishes a server, and services Strukt tested', () => {
  const CASES: [string, Partial<McpServerView>, boolean][] = [
    [
      'Jira',
      { id: 'jira', displayName: 'Jira', transport: 'stdio', command: 'uvx mcp-atlassian', oauth: false },
      false,
    ],
    [
      'GitLab',
      {
        id: 'gitlab',
        displayName: 'GitLab',
        command: 'https://gitlab.com/api/v4/mcp',
        category: 'code_host',
      },
      true,
    ],
    [
      'Bitbucket on Atlassian’s server',
      {
        id: 'atlassian',
        displayName: 'Atlassian',
        command: 'https://mcp.atlassian.com/v2/mcp',
        category: 'other',
        suggestedCategory: 'code_host',
      },
      true,
    ],
    [
      'Notion',
      { id: 'notion', displayName: 'Notion', command: 'https://mcp.notion.com/mcp', category: 'docs' },
      true,
    ],
    [
      'Slack',
      { id: 'slack', displayName: 'Slack', command: 'https://mcp.slack.com/mcp', category: 'messaging' },
      true,
    ],
  ];

  it.each(CASES)(
    '%s: no note about testing, the Official badge on the service’s own server, and the profile shows',
    async (_n, change, official) => {
      bridge();
      const { container } = render(<McpServerCard server={{ ...BASE, ...change }} onChanged={() => {}} />);
      expect(container.textContent).not.toMatch(/hasn’t tested|Not in Strukt yet|Community/);
      expect(Boolean(screen.queryByText('Official'))).toBe(official);
      expect(container.textContent).not.toMatch(/undefined|NaN|\[object Object\]/);
      await userEvent.click(screen.getByRole('button', { name: /What it gives you/ }));
      await screen.findByLabelText('What it lets you do');
      const dialog = screen.getByRole('dialog');
      const body = dialog.querySelector('[class*="giveBody"]') as HTMLElement;
      expect(body.textContent).not.toContain('Tested');
      expect(dialog.textContent).not.toMatch(/undefined|NaN|\[object Object\]/);
    },
  );

  it('says Linear’s MCP server is tested in its profile, the one MCP route that is, with no pill on the card', async () => {
    bridge();
    const { unmount } = render(
      <McpServerCard
        server={{
          ...BASE,
          id: 'linear-mcp',
          displayName: 'Linear (MCP)',
          command: 'https://mcp.linear.app/mcp',
        }}
        onChanged={() => {}}
      />,
    );
    // The card carries only its status and the Official badge: no Tested pill.
    expect(screen.queryByText('Tested with Strukt')).toBeNull();
    expect(screen.getByText('Official')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: /What it gives you/ }));
    await screen.findByLabelText('What it lets you do');
    const body = screen.getByRole('dialog').querySelector('[class*="giveBody"]') as HTMLElement;
    expect(body.textContent).toContain('TestedWith Strukt, against the real service');
    unmount();
    render(
      <McpServerCard
        server={{ ...BASE, id: 'jira', displayName: 'Jira', command: 'uvx mcp-atlassian' }}
        onChanged={() => {}}
      />,
    );
    expect(screen.queryByText('Tested with Strukt')).toBeNull();
    expect(screen.queryByText('Community')).toBeNull();
  });

  it('says who publishes a third-party server, from the engine or worked out on the card', () => {
    bridge();
    const { unmount } = render(
      <McpServerCard
        server={{
          ...BASE,
          id: 'resend',
          displayName: 'resend',
          transport: 'stdio',
          command: 'uvx mcparmory-resend==1.0.2',
        }}
        onChanged={() => {}}
      />,
    );
    // Only its name says Resend: it names its publisher, with no comparison.
    expect(screen.getByText('Published by MCP Armory')).toBeTruthy();
    expect(screen.queryByText('Official')).toBeNull();
    unmount();
    render(
      <McpServerCard
        server={{
          ...BASE,
          id: 'resend',
          displayName: 'Resend',
          command: 'https://mcp.resend.com/mcp',
          origin: { official: true, service: 'Resend', publisher: 'Resend', gateway: false, basis: 'known' },
        }}
        onChanged={() => {}}
      />,
    );
    expect(screen.getByText('Official').getAttribute('title')).toBe('Published by Resend');
  });

  it('says nothing about who publishes a program you typed in, or an API source', async () => {
    bridge();
    for (const change of [
      {
        id: 'scripts',
        displayName: 'Team scripts',
        command: 'node ./scripts/mcp.js',
        transport: 'stdio' as const,
      },
      {
        id: 'gh-api',
        displayName: 'GitHub API',
        command: 'GET https://api.github.com/x',
        transport: 'api' as const,
      },
    ]) {
      const { container, unmount } = render(
        <McpServerCard server={{ ...BASE, ...change }} onChanged={() => {}} />,
      );
      expect(container.textContent).not.toMatch(/Official|Runs through|Published by|Tested with/);
      unmount();
    }
  });
});
