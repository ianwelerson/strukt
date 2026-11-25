/**
 * Fake MCP servers shaped like the ones people connect (WS3's representative matrix): their tool
 * names, descriptions, marks, resources and the way each signs in. They are fakes written for
 * these tests from each service's public tool lists. Nothing here reaches a real service.
 *
 * Each fake checks the secret it was started with on every call, so a test proves the server got
 * its own key, header or OAuth token.
 */
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import {
  CallToolRequestSchema,
  ListResourcesRequestSchema,
  ListResourceTemplatesRequestSchema,
  ListToolsRequestSchema,
  ReadResourceRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import type { McpResource, McpTarget, McpTool, ServerConfigInput } from '../../src/index';

type Schema = Record<string, unknown>;
const obj = (props: Record<string, string> = {}, required: string[] = []): Schema => ({
  type: 'object',
  properties: Object.fromEntries(Object.entries(props).map(([k, type]) => [k, { type }])),
  ...(required.length ? { required } : {}),
});
const RO = { readOnlyHint: true, destructiveHint: false } as const;
const W = { readOnlyHint: false, destructiveHint: false } as const;
const DEL = { readOnlyHint: false, destructiveHint: true } as const;

const tool = (
  name: string,
  description: string,
  inputSchema: Schema = obj(),
  annotations?: McpTool['annotations'],
): McpTool => ({ name, description, inputSchema, ...(annotations ? { annotations } : {}) });

/** How a matrix server signs in, as people set it up. */
export type MatrixSignIn =
  { kind: 'oauth' } | { kind: 'header'; header: string } | { kind: 'env'; variable: string };

export interface MatrixServer {
  id: string;
  name: string;
  /** What the service is, for the report. */
  service: string;
  config: ServerConfigInput;
  signIn: MatrixSignIn;
  /** The secret the fake accepts. */
  secret: string;
  tools: McpTool[];
  resources?: (McpResource & { text?: string })[];
  /** The category its profile should find. */
  category: string;
  /** Operations its profile should find, by id. */
  operations: string[];
  /** A tool a chat uses, and one a dashboard reads (a tool name or a resource URI). */
  chatTool?: string;
  dashboardRead: { tool: string } | { resource: string };
}

export const LINEAR: MatrixServer = {
  id: 'linear',
  name: 'Linear',
  service: 'Linear',
  config: { transport: 'http', url: 'https://mcp.linear.example/mcp', oauth: true },
  signIn: { kind: 'oauth' },
  secret: 'lin-access-1',
  tools: [
    tool(
      'list_issues',
      'List issues in the workspace. Filter by assignee ("me"), team, state or a search query.',
      obj({ query: 'string', assignee: 'string', team: 'string', state: 'string' }),
      RO,
    ),
    tool(
      'get_issue',
      'Retrieve detailed information about an issue by ID.',
      obj({ id: 'string' }, ['id']),
      RO,
    ),
    tool(
      'save_issue',
      'Create or update a Linear issue. Pass an id to update it, for example to change its state.',
      obj({ id: 'string', title: 'string', description: 'string', team: 'string', state: 'string' }),
      W,
    ),
    tool(
      'save_comment',
      'Create or update a comment on an issue.',
      obj({ issueId: 'string', body: 'string' }, ['body']),
      W,
    ),
    tool('list_issue_statuses', 'List the issue statuses of a team.', obj({ team: 'string' }, ['team']), RO),
    tool('list_teams', 'List teams in the workspace.', obj(), RO),
    tool('list_projects', 'List projects in the workspace.', obj(), RO),
    tool('get_workspace', 'The workspace you are signed in to.', obj(), RO),
    tool('delete_comment', 'Delete a comment.', obj({ id: 'string' }, ['id']), DEL),
  ],
  category: 'tracker',
  operations: ['list', 'search', 'read', 'create', 'status', 'comment', 'projects', 'teams'],
  chatTool: 'list_issues',
  dashboardRead: { tool: 'list_issues' },
};

/**
 * Jira through the community server most Jira users run (`uvx mcp-atlassian`, public README and
 * tools reference, read 8 November 2026): Jira Cloud's address, your email and an API token in
 * its environment, and tool names starting `jira_`. It marks nothing, so lookups and changes
 * both ask first. Its tools here are the ones a tracker uses, out of about 40.
 */
export const JIRA: MatrixServer = {
  id: 'jira',
  name: 'Jira',
  service: 'Jira (mcp-atlassian-shaped)',
  config: {
    transport: 'stdio',
    command: 'uvx',
    args: ['mcp-atlassian'],
    env: { JIRA_URL: 'https://acme.atlassian.example', JIRA_USERNAME: 'me@acme.example' },
    secretEnv: ['JIRA_API_TOKEN'],
  },
  signIn: { kind: 'env', variable: 'JIRA_API_TOKEN' },
  secret: 'jira-token-1',
  tools: [
    tool('jira_search', 'Search Jira issues using JQL.', obj({ jql: 'string', limit: 'number' }, ['jql'])),
    tool(
      'jira_get_issue',
      'Get details of a specific Jira issue.',
      obj({ issue_key: 'string', fields: 'string' }, ['issue_key']),
    ),
    tool(
      'jira_create_issue',
      'Create a new Jira issue.',
      obj({ project_key: 'string', summary: 'string', issue_type: 'string' }, [
        'project_key',
        'summary',
        'issue_type',
      ]),
    ),
    tool(
      'jira_add_comment',
      'Add a comment to a Jira issue.',
      obj({ issue_key: 'string', comment: 'string' }, ['issue_key', 'comment']),
    ),
    tool(
      'jira_get_transitions',
      'Get available status transitions for a Jira issue.',
      obj({ issue_key: 'string' }, ['issue_key']),
    ),
    tool(
      'jira_transition_issue',
      'Transition a Jira issue to a new status.',
      obj({ issue_key: 'string', transition_id: 'string', comment: 'string' }, [
        'issue_key',
        'transition_id',
      ]),
    ),
    tool('jira_get_all_projects', 'Get all Jira projects you can see.', obj()),
  ],
  category: 'tracker',
  operations: ['search', 'read', 'create', 'status', 'comment', 'projects'],
  chatTool: 'jira_get_issue',
  dashboardRead: { tool: 'jira_search' },
};

/**
 * Jira through Atlassian's own remote server (`https://mcp.atlassian.com/v2/mcp`, public docs
 * read 8 November 2026): OAuth in the browser, camelCase tool names. The same server also
 * serves Confluence and Bitbucket; here it lists only Jira's tools.
 */
export const JIRA_CLOUD: MatrixServer = {
  id: 'atlassian',
  name: 'Atlassian',
  service: 'Jira (Atlassian remote-shaped)',
  config: { transport: 'http', url: 'https://mcp.atlassian.example/v2/mcp', oauth: true },
  signIn: { kind: 'oauth' },
  secret: 'atlassian-access-1',
  tools: [
    tool(
      'searchJiraIssuesUsingJql',
      'Search Jira issues using JQL.',
      obj({ cloudId: 'string', jql: 'string' }, ['cloudId', 'jql']),
      RO,
    ),
    tool(
      'getJiraIssue',
      'Get the details of a Jira issue by its id or key.',
      obj({ cloudId: 'string', issueIdOrKey: 'string' }, ['cloudId', 'issueIdOrKey']),
      RO,
    ),
    tool(
      'createJiraIssue',
      'Create a new Jira issue in a project.',
      obj({ cloudId: 'string', projectKey: 'string', summary: 'string', issueTypeName: 'string' }),
      W,
    ),
    tool(
      'addOrEditJiraIssueComment',
      'Add a comment to a Jira issue, or edit one.',
      obj({ cloudId: 'string', issueIdOrKey: 'string', commentBody: 'string' }),
      W,
    ),
    tool(
      'listJiraIssueTransitions',
      'List the transitions available for a Jira issue.',
      obj({ cloudId: 'string', issueIdOrKey: 'string' }, ['cloudId', 'issueIdOrKey']),
      RO,
    ),
    tool(
      'transitionJiraIssue',
      'Move a Jira issue to another status with a transition.',
      obj({ cloudId: 'string', issueIdOrKey: 'string', transition: 'string' }),
      W,
    ),
    tool('listJiraProjects', 'List the Jira projects you can see.', obj({ cloudId: 'string' }), RO),
    tool('getJiraCurrentUser', 'The Jira user you are signed in as.', obj({ cloudId: 'string' }), RO),
  ],
  category: 'tracker',
  operations: ['search', 'read', 'create', 'status', 'comment', 'projects'],
  chatTool: 'listJiraProjects',
  dashboardRead: { tool: 'searchJiraIssuesUsingJql' },
};

export const GITHUB: MatrixServer = {
  id: 'github',
  name: 'GitHub',
  service: 'GitHub (GitHub-shaped)',
  config: {
    transport: 'http',
    url: 'https://api.github.example/mcp/',
    secretHeaders: [{ name: 'Authorization', prefix: 'Bearer ' }],
  },
  signIn: { kind: 'header', header: 'Authorization' },
  secret: 'ghp_fake_matrix_token_1',
  tools: [
    tool('search_repositories', 'Search for GitHub repositories.', obj({ query: 'string' }, ['query']), RO),
    tool(
      'list_pull_requests',
      'List pull requests in a repository.',
      obj({ owner: 'string', repo: 'string' }),
      RO,
    ),
    tool(
      'get_pull_request',
      'Get the details of a pull request.',
      obj({ owner: 'string', repo: 'string', pullNumber: 'number' }, ['owner', 'repo', 'pullNumber']),
      RO,
    ),
    tool(
      'create_pull_request',
      'Open a new pull request.',
      obj({ owner: 'string', repo: 'string', title: 'string', head: 'string', base: 'string' }),
      W,
    ),
    tool(
      'get_file_contents',
      'Read a file or folder from a repository.',
      obj({ path: 'string' }, ['path']),
      RO,
    ),
    tool('list_commits', 'List commits on a branch.', obj({ owner: 'string', repo: 'string' }), RO),
    tool('list_issues', 'List issues in a repository.', obj({ owner: 'string', repo: 'string' }), RO),
    tool('create_issue', 'Open an issue in a repository.', obj({ title: 'string' }, ['title']), W),
    tool(
      'list_workflow_runs',
      'List workflow runs of a repository.',
      obj({ owner: 'string', repo: 'string' }),
      RO,
    ),
  ],
  category: 'code_host',
  operations: ['repos', 'prs', 'openPr', 'files', 'issues', 'pipelines'],
  chatTool: 'search_repositories',
  dashboardRead: { tool: 'list_pull_requests' },
};

/**
 * GitLab's own server (`https://<host>/api/v4/mcp`, public docs and tools reference read
 * 8 November 2026): HTTP with OAuth (the `mcp` scope), `save_…` tools that create or update.
 */
export const GITLAB: MatrixServer = {
  id: 'gitlab',
  name: 'GitLab',
  service: 'GitLab (GitLab-shaped)',
  config: { transport: 'http', url: 'https://gitlab.example/api/v4/mcp', oauth: true },
  signIn: { kind: 'oauth' },
  secret: 'gitlab-oauth-access-1',
  tools: [
    tool('get_project', 'Get a project by its id or path.', obj({ id: 'string' }, ['id']), RO),
    tool('list_projects', 'List projects (repositories) you can reach.', obj(), RO),
    tool('list_merge_requests', 'List merge requests of a project.', obj({ id: 'string' }), RO),
    tool(
      'get_merge_request',
      'Get one merge request with its diffs, commits and pipelines.',
      obj({ id: 'string', merge_request_iid: 'number' }, ['id', 'merge_request_iid']),
      RO,
    ),
    tool(
      'save_merge_request',
      'Create a merge request, or update one.',
      obj({ id: 'string', title: 'string', source_branch: 'string', target_branch: 'string' }),
      W,
    ),
    tool(
      'get_repository_file',
      'Read a file from a repository.',
      obj({ id: 'string', file_path: 'string' }, ['id', 'file_path']),
      RO,
    ),
    tool('list_pipelines', 'List pipelines of a project.', obj({ id: 'string' }), RO),
    tool(
      'list_work_items',
      'List the work items (issues, tasks, epics) of a project.',
      obj({ id: 'string' }),
      RO,
    ),
    tool(
      'search',
      'Search across projects, issues and merge requests.',
      obj({ search: 'string' }, ['search']),
      RO,
    ),
  ],
  category: 'code_host',
  operations: ['repos', 'prs', 'openPr', 'files', 'pipelines'],
  chatTool: 'get_project',
  dashboardRead: { tool: 'list_merge_requests' },
};

/**
 * Bitbucket Cloud through Atlassian's remote server (public docs read 8 November 2026): OAuth,
 * camelCase `…Bitbucket…` tool names, listed only when the workspace is linked to an
 * organization. The server's address doesn't say Bitbucket: its tools do.
 */
export const BITBUCKET: MatrixServer = {
  id: 'bitbucket',
  name: 'Bitbucket',
  service: 'Bitbucket (Atlassian remote-shaped)',
  config: { transport: 'http', url: 'https://mcp.atlassian.example/v2/mcp', oauth: true },
  signIn: { kind: 'oauth' },
  secret: 'bitbucket-access-1',
  tools: [
    tool('listBitbucketWorkspaces', 'List the workspaces you belong to.', obj(), RO),
    tool('listBitbucketRepositories', 'List repositories in a workspace.', obj({ workspace: 'string' }), RO),
    tool(
      'listBitbucketRepoPullRequests',
      'List pull requests of a repository.',
      obj({ workspace: 'string', repoSlug: 'string' }),
      RO,
    ),
    tool(
      'getBitbucketRepoPullRequest',
      'Get one pull request.',
      obj({ workspace: 'string', repoSlug: 'string', pullRequestId: 'number' }, [
        'workspace',
        'repoSlug',
        'pullRequestId',
      ]),
      RO,
    ),
    tool(
      'createBitbucketRepoPullRequest',
      'Create a pull request.',
      obj({ workspace: 'string', repoSlug: 'string', title: 'string' }),
      W,
    ),
    tool(
      'getBitbucketRepoFileContent',
      'Read a file from a repository.',
      obj({ workspace: 'string', repoSlug: 'string', path: 'string' }, ['workspace', 'repoSlug', 'path']),
      RO,
    ),
    tool(
      'listBitbucketRepoPipelines',
      'List pipeline runs.',
      obj({ workspace: 'string', repoSlug: 'string' }),
      RO,
    ),
  ],
  category: 'code_host',
  operations: ['repos', 'prs', 'openPr', 'files', 'pipelines'],
  chatTool: 'listBitbucketRepositories',
  dashboardRead: { tool: 'listBitbucketRepoPullRequests' },
};

export const RESEND: MatrixServer = {
  id: 'resend',
  name: 'Resend',
  service: 'Resend (Resend-shaped)',
  config: {
    transport: 'stdio',
    command: 'npx',
    args: ['-y', 'resend-shaped-mcp'],
    secretEnv: ['RESEND_API_KEY'],
  },
  signIn: { kind: 'env', variable: 'RESEND_API_KEY' },
  secret: 're_fake_matrix_1',
  tools: [
    tool(
      'send-email',
      'Send an email to one or more recipients.',
      obj({ to: 'string', subject: 'string', text: 'string' }, ['to', 'subject']),
      W,
    ),
    tool('list-emails', 'List emails you sent, newest first.', obj({ limit: 'number' }), RO),
    tool('get-email', 'Get one sent email with its delivery status.', obj({ id: 'string' }, ['id']), RO),
    tool('list-domains', 'List your sending domains and whether each is verified.', obj(), RO),
    tool('list-audiences', 'List your audiences.', obj(), RO),
    tool(
      'list-contacts',
      'List the contacts of an audience.',
      obj({ audienceId: 'string' }, ['audienceId']),
      RO,
    ),
    tool('create-broadcast', 'Create a broadcast to an audience.', obj({ audienceId: 'string' }), W),
    tool('remove-contact', 'Remove a contact from an audience.', obj({ id: 'string' }), DEL),
  ],
  category: 'email',
  operations: ['send', 'emails', 'domains', 'audiences', 'broadcasts'],
  chatTool: 'list-domains',
  dashboardRead: { tool: 'list-emails' },
};

export const POSTGRES: MatrixServer = {
  id: 'postgres',
  name: 'Local Postgres',
  service: 'PostgreSQL (PostgreSQL-shaped)',
  config: {
    transport: 'stdio',
    command: 'npx',
    args: ['-y', 'postgres-shaped-mcp'],
    secretEnv: ['DATABASE_URL'],
  },
  signIn: { kind: 'env', variable: 'DATABASE_URL' },
  secret: 'postgres://me:pw@127.0.0.1:5432/app',
  // One query tool with no marks, and each table's schema as a resource.
  tools: [tool('query', 'Run a read-only SQL query.', obj({ sql: 'string' }, ['sql']))],
  resources: [
    {
      kind: 'resource',
      uri: 'postgres://127.0.0.1/users/schema',
      name: 'users table schema',
      mimeType: 'application/json',
      text: JSON.stringify([{ column_name: 'id', data_type: 'integer' }]),
    },
    {
      kind: 'resource',
      uri: 'postgres://127.0.0.1/orders/schema',
      name: 'orders table schema',
      mimeType: 'application/json',
      text: JSON.stringify([{ column_name: 'total', data_type: 'numeric' }]),
    },
  ],
  category: 'database',
  operations: ['query'],
  chatTool: 'query',
  dashboardRead: { resource: 'postgres://127.0.0.1/users/schema' },
};

/**
 * Notion's hosted server (`https://mcp.notion.com/mcp`, public docs read 8 November 2026):
 * OAuth in the browser, `notion-…` tool names.
 */
export const NOTION: MatrixServer = {
  id: 'notion',
  name: 'Notion',
  service: 'Notion (Notion-shaped)',
  config: { transport: 'http', url: 'https://mcp.notion.example/mcp', oauth: true },
  signIn: { kind: 'oauth' },
  secret: 'notion-access-1',
  tools: [
    tool('notion-search', 'Search pages in the Notion workspace.', obj({ query: 'string' }, ['query']), RO),
    tool('notion-fetch', 'Read a Notion page by its URL or id.', obj({ id: 'string' }, ['id']), RO),
    tool('notion-create-pages', 'Create one or more pages.', obj({ parent: 'string', pages: 'array' }), W),
    tool('notion-update-page', 'Change the properties or content of a page.', obj({ page_id: 'string' }), W),
    tool(
      'notion-create-comment',
      'Add a comment to a page.',
      obj({ page_id: 'string', rich_text: 'string' }),
      W,
    ),
    tool('notion-get-self', 'The bot user and workspace you are signed in to.', obj(), RO),
  ],
  category: 'docs',
  operations: ['search', 'read', 'write'],
  chatTool: 'notion-get-self',
  dashboardRead: { tool: 'notion-search' },
};

/**
 * Slack's own server (`https://mcp.slack.com/mcp`, public docs read 8 November 2026): Streamable
 * HTTP only, OAuth with a user token, `slack_…` tool names.
 */
export const SLACK: MatrixServer = {
  id: 'slack',
  name: 'Slack',
  service: 'Slack (Slack-shaped)',
  config: { transport: 'http', url: 'https://mcp.slack.example/mcp', oauth: true },
  signIn: { kind: 'oauth' },
  secret: 'xoxp-fake-matrix-1',
  tools: [
    tool(
      'slack_search_public',
      'Search messages and files in public channels.',
      obj({ query: 'string' }, ['query']),
      RO,
    ),
    tool('slack_search_channels', 'Find channels by name or description.', obj({ query: 'string' }), RO),
    tool(
      'slack_read_channel',
      'Read the messages of a channel, newest first.',
      obj({ channel_id: 'string' }, ['channel_id']),
      RO,
    ),
    tool(
      'slack_read_thread',
      'Read a message thread with all its replies.',
      obj({ channel_id: 'string', message_ts: 'string' }, ['channel_id', 'message_ts']),
      RO,
    ),
    tool(
      'slack_send_message',
      'Send a message to a channel or a person.',
      obj({ channel_id: 'string', message: 'string' }),
      W,
    ),
    tool('slack_search_users', 'Find people by name or email.', obj({ query: 'string' }), RO),
  ],
  category: 'messaging',
  operations: ['channels', 'history', 'post'],
  chatTool: 'slack_search_channels',
  dashboardRead: { tool: 'slack_search_channels' },
};

/** A server someone wrote for themselves: odd names, no descriptions, no marks, over SSE. */
export const CUSTOM: MatrixServer = {
  id: 'odd-tools',
  name: 'Team scripts',
  service: 'Custom server (odd names, no marks)',
  config: { transport: 'sse', url: 'http://127.0.0.1:4590/sse', secretHeaders: [{ name: 'X-Api-Key' }] },
  signIn: { kind: 'header', header: 'X-Api-Key' },
  secret: 'custom-key-1',
  tools: [
    tool('zap', ''),
    tool('doThing', ''),
    tool('x_fetch_v2', ''),
    tool('Frobnicate-Widgets', '', obj({ n: 'number' })),
  ],
  category: 'other',
  operations: [],
  chatTool: 'x_fetch_v2',
  dashboardRead: { tool: 'x_fetch_v2' },
};

/** Only resources, no tools at all. */
export const RESOURCES_ONLY: MatrixServer = {
  id: 'handbook',
  name: 'Handbook files',
  service: 'Resources-only server',
  config: { transport: 'stdio', command: 'npx', args: ['-y', 'handbook-shaped-mcp'] },
  signIn: { kind: 'env', variable: '' },
  secret: '',
  tools: [],
  resources: [
    {
      kind: 'resource',
      uri: 'handbook://onboarding',
      name: 'Onboarding',
      mimeType: 'text/markdown',
      text: '# Welcome',
    },
    {
      kind: 'resource',
      uri: 'handbook://holidays.json',
      name: 'Holidays',
      mimeType: 'application/json',
      text: '[]',
    },
    { kind: 'template', uri: 'handbook://people/{name}', name: 'A person' },
  ],
  category: 'other',
  operations: [],
  dashboardRead: { resource: 'handbook://holidays.json' },
};

export const MATRIX: readonly MatrixServer[] = [
  LINEAR,
  JIRA,
  JIRA_CLOUD,
  GITHUB,
  GITLAB,
  BITBUCKET,
  RESEND,
  POSTGRES,
  NOTION,
  SLACK,
  CUSTOM,
  RESOURCES_ONLY,
];

/** The secret a target carries, as the server would see it. */
async function givenSecret(s: MatrixServer, target: McpTarget): Promise<string | undefined> {
  if (target.transport === 'stdio')
    return s.signIn.kind === 'env' ? target.env[s.signIn.variable] : undefined;
  if (s.signIn.kind === 'header') {
    const v = target.headers[s.signIn.header];
    return v?.replace(/^Bearer /, '');
  }
  if (s.signIn.kind === 'oauth') return (await target.authProvider?.tokens())?.access_token;
  return undefined;
}

/** Every call a matrix fake answered: which server, which tool, with what. */
export interface MatrixCall {
  server: string;
  tool: string;
  args: Record<string, unknown>;
}

/**
 * The fake for one matrix server, for `memoryConnector`. A call with a wrong secret fails the
 * way a real server's would (an HTTP-style 401 on the error's code).
 */
export function matrixFactory(s: MatrixServer, calls: MatrixCall[] = []) {
  return (target: McpTarget) => {
    const server = new Server(
      { name: `${s.id}-fake`, version: '1.0.0', title: s.name, description: `A fake ${s.service} server.` },
      {
        capabilities: {
          ...(s.tools.length ? { tools: {} } : {}),
          ...(s.resources?.length ? { resources: {} } : {}),
        },
      },
    );
    const guard = async () => {
      if (!s.secret) return;
      const given = await givenSecret(s, target);
      if (given !== s.secret) throw Object.assign(new Error('401 Unauthorized'), { code: 401 });
    };
    if (s.tools.length) {
      server.setRequestHandler(ListToolsRequestSchema, async () => {
        await guard();
        return {
          tools: s.tools.map((t) => ({
            name: t.name,
            description: t.description,
            inputSchema: t.inputSchema as { type: 'object' },
            ...(t.annotations ? { annotations: t.annotations } : {}),
          })),
        };
      });
      server.setRequestHandler(CallToolRequestSchema, async (req) => {
        await guard();
        const name = req.params.name;
        calls.push({
          server: s.id,
          tool: name,
          args: (req.params.arguments ?? {}) as Record<string, unknown>,
        });
        if (!s.tools.some((t) => t.name === name))
          return { isError: true, content: [{ type: 'text', text: `No tool ${name}` }] };
        return {
          content: [{ type: 'text', text: JSON.stringify({ server: s.id, tool: name, rows: [{ id: 1 }] }) }],
        };
      });
    }
    if (s.resources?.length) {
      const fixed = s.resources.filter((r) => r.kind === 'resource');
      const templates = s.resources.filter((r) => r.kind === 'template');
      server.setRequestHandler(ListResourcesRequestSchema, () => ({
        resources: fixed.map((r) => ({
          uri: r.uri,
          name: r.name,
          ...(r.mimeType ? { mimeType: r.mimeType } : {}),
        })),
      }));
      server.setRequestHandler(ListResourceTemplatesRequestSchema, () => ({
        resourceTemplates: templates.map((r) => ({ uriTemplate: r.uri, name: r.name })),
      }));
      server.setRequestHandler(ReadResourceRequestSchema, async (req) => {
        await guard();
        const r = fixed.find((x) => x.uri === req.params.uri);
        if (!r) throw new Error(`No resource ${req.params.uri}`);
        return {
          contents: [{ uri: r.uri, ...(r.mimeType ? { mimeType: r.mimeType } : {}), text: r.text ?? '' }],
        };
      });
    }
    return server;
  };
}

/** The key `memoryConnector` finds a matrix server by: its package or its address. */
export const matrixKey = (s: MatrixServer): string =>
  s.config.transport === 'stdio' ? (s.config.args ?? []).at(-1)! : s.config.url;
