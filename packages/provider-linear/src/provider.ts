import {
  KEY_PATTERN,
  normalizeStatus,
  requestJson,
  SECRET_NAMES,
  type Fetch,
  type ItemRef,
  type ProviderManifest,
  type SecretSource,
  type SecretStore,
  type TrackerPriority,
  type PriorityLevel,
  type TrackerMention,
  type TrackerProvider,
  type TrackerStatus,
  type TrackerUser,
  type WorkItem,
  type WorkItemDetail,
} from '@strukt/providers';
import { StruktError } from '@strukt/shared';
import { LINEAR_OAUTH_SECRET, oauthAccessToken, signInWithLinear } from './oauth';

export const LINEAR_ID = 'linear';

export const LINEAR_MANIFEST: ProviderManifest<'tracker'> = {
  kind: 'tracker',
  id: LINEAR_ID,
  displayName: 'Linear',
  description: 'Tracker: assigned issues, statuses, relations and comments',
  auth: 'api_key',
  authMethods: ['api_key', 'oauth'],
  secret: SECRET_NAMES.linearApiKey,
  tested: true,
  settings: {
    type: 'object',
    properties: {
      doneWindowDays: {
        type: 'number',
        title: 'Keep finished issues for',
        description: 'Days a finished issue stays in Done.',
        default: 14,
      },
    },
  },
};

export interface LinearOptions {
  secrets: SecretSource;
  /**
   * Where OAuth tokens are saved and refreshed (the Keychain). Without it, only an API key
   * signs in.
   */
  store?: SecretStore;
  /** Your Linear OAuth app's client id, when it is set up beforehand (sign-in can also pass one). */
  oauthClientId?: string;
  /** Linear's OAuth pages (tests point them at a fake server). */
  authorizeUrl?: string;
  tokenUrl?: string;
  /** The GraphQL endpoint (https://api.linear.app/graphql; tests point it at a fake server). */
  apiUrl?: string;
  fetch?: Fetch;
  /** Issues per page (default 100). */
  pageSize?: number;
  /** Finished issues stay listed this long (default 14 days). */
  doneWindowDays?: number;
}

/** The fields Strukt reads for a row on the board. Nothing more is fetched while polling. */
const ISSUE_FIELDS = `
  id identifier title url estimate priority priorityLabel updatedAt
  state { id name type }
  team { id key }
  parent { identifier title url }
  labels { nodes { name } }
  inverseRelations { nodes { type issue { identifier title url } } }
`;

export const QUERIES = {
  Viewer: `query Viewer { viewer { id name email } }`,
  // Today's people inbox: recent notifications. Mentions and assignments are kept by category.
  Mentions: `query Mentions($first: Int!, $since: DateTimeOrDuration!) {
  notifications(first: $first, filter: { createdAt: { gte: $since } }) {
    nodes {
      id
      category
      createdAt
      actor { name }
      ... on IssueNotification { issue { identifier title url } comment { body url } }
    }
  }
}`,
  AssignedIssues: `query AssignedIssues($first: Int!, $after: String, $doneSince: DateTimeOrDuration!, $updatedSince: DateTimeOrDuration) {
  viewer {
    assignedIssues(
      first: $first
      after: $after
      orderBy: updatedAt
      filter: {
        updatedAt: { gt: $updatedSince }
        or: [
          { state: { type: { nin: ["completed", "canceled"] } } }
          { completedAt: { gt: $doneSince } }
          { canceledAt: { gt: $doneSince } }
        ]
      }
    ) {
      nodes { ${ISSUE_FIELDS} }
      pageInfo { hasNextPage endCursor }
    }
  }
}`,
  Issue: `query Issue($id: String!) {
  issue(id: $id) {
    ${ISSUE_FIELDS}
    description
    assignee { id name displayName email }
    project { id name }
    comments(first: 50) { nodes { id body createdAt user { name } } }
    children { nodes { identifier title url } }
  }
}`,
  TeamStates: `query TeamStates($teamId: String!) {
  team(id: $teamId) { states { nodes { id name type position } } }
}`,
  UpdateIssueState: `mutation UpdateIssueState($id: String!, $stateId: String!) {
  issueUpdate(id: $id, input: { stateId: $stateId }) { success }
}`,
  UpdateIssue: `mutation UpdateIssue($id: String!, $input: IssueUpdateInput!) {
  issueUpdate(id: $id, input: $input) { success }
}`,
  TeamMembers: `query TeamMembers($teamId: String!) {
  viewer { id }
  team(id: $teamId) { members(first: 250) { nodes { id name displayName email active } } }
}`,
  CreateComment: `mutation CreateComment($issueId: String!, $body: String!) {
  commentCreate(input: { issueId: $issueId, body: $body }) { success }
}`,
  DeleteComment: `mutation DeleteComment($id: String!) {
  commentDelete(id: $id) { success }
}`,
  Teams: `query Teams {
  teams(first: 100) { nodes { id name key labels(first: 250) { nodes { id name } } } }
}`,
  CreateIssue: `mutation CreateIssue($teamId: String!, $title: String!, $description: String, $labelIds: [String!]) {
  issueCreate(input: { teamId: $teamId, title: $title, description: $description, labelIds: $labelIds }) {
    success
    issue { identifier title url }
  }
}`,
} as const;
export type LinearOperation = keyof typeof QUERIES;

interface LinearRef {
  identifier: string;
  title: string;
  url: string;
}
export interface LinearIssue extends LinearRef {
  id: string;
  estimate: number | null;
  /** 0 none, 1 urgent, 2 high, 3 medium, 4 low. */
  priority?: number | null;
  priorityLabel?: string | null;
  updatedAt: string;
  state: { id: string; name: string; type: string };
  team: { id: string; key: string };
  parent: LinearRef | null;
  labels: { nodes: { name: string }[] };
  inverseRelations: { nodes: { type: string; issue: LinearRef }[] };
}
interface LinearUser {
  id: string;
  name: string;
  displayName?: string | null;
  email?: string | null;
  active?: boolean | null;
}
interface LinearIssueDetail extends LinearIssue {
  description: string | null;
  assignee?: LinearUser | null;
  project?: { id: string; name: string } | null;
  comments: { nodes: { id: string; body: string; createdAt: string; user: { name: string } | null }[] };
  children: { nodes: LinearRef[] };
}

const ref = (r: LinearRef): ItemRef => ({
  provider: LINEAR_ID,
  key: r.identifier,
  url: r.url,
  title: r.title,
});
const status = (s: { id: string; name: string; type: string }): TrackerStatus => ({
  id: s.id,
  name: s.name,
  type: normalizeStatus(s),
});

const LINEAR_PRIORITIES = { 1: 'urgent', 2: 'high', 3: 'medium', 4: 'low' } as const;
const PRIORITY_NAMES = { urgent: 'Urgent', high: 'High', medium: 'Medium', low: 'Low' } as const;

/** A level as Linear's priority number (none is 0). */
export const LINEAR_PRIORITY_NUMBER: Record<PriorityLevel, number> = {
  urgent: 1,
  high: 2,
  medium: 3,
  low: 4,
};

const userOf = (u: LinearUser, viewerId?: string): TrackerUser => ({
  id: u.id,
  name: u.name || u.displayName || u.email || u.id,
  ...(u.email ? { email: u.email } : {}),
  ...(viewerId && u.id === viewerId ? { me: true } : {}),
});

/** Linear's priority number as a level, with its own label. None (0) is no priority. */
export function priorityOf(i: Pick<LinearIssue, 'priority' | 'priorityLabel'>): TrackerPriority | undefined {
  const level = LINEAR_PRIORITIES[i.priority as keyof typeof LINEAR_PRIORITIES];
  return level ? { level, name: i.priorityLabel?.trim() || PRIORITY_NAMES[level] } : undefined;
}

export function toWorkItem(i: LinearIssue): WorkItem {
  const priority = priorityOf(i);
  return {
    ref: ref(i),
    title: i.title,
    status: status(i.state),
    ...(priority ? { priority } : {}),
    ...(i.estimate !== null && i.estimate !== undefined ? { estimate: i.estimate } : {}),
    ...(i.parent ? { parent: ref(i.parent) } : {}),
    // "A blocks B" is stored on A; B sees it as an inverse relation.
    blockedBy: i.inverseRelations.nodes.filter((r) => r.type === 'blocks').map((r) => ref(r.issue)),
    labels: i.labels.nodes.map((l) => l.name),
    container: i.team.id,
    updatedAt: new Date(i.updatedAt),
  };
}

/** One entry of a GraphQL answer's `errors`. */
interface LinearGqlError {
  message: string;
  extensions?: { code?: string };
}

/** What a Linear GraphQL error means from your side, on HTTP 200 or 400. */
export function linearError(error: LinearGqlError): StruktError {
  if (/not found/i.test(error.message)) return new StruktError('NOT_FOUND', `Linear: ${error.message}.`);
  const code = error.extensions?.code;
  if (code === 'AUTHENTICATION_ERROR')
    return new StruktError('UNAUTHORIZED', 'Linear didn’t accept the API key. Connect it again.');
  if (code === 'RATELIMITED')
    return new StruktError(
      'UNAVAILABLE',
      'Linear’s rate limit is used up for now. Strukt tries again in a few minutes.',
      { details: { rateLimited: true } },
    );
  if (code === 'FORBIDDEN' || /permission|not allowed|forbidden/i.test(error.message))
    return new StruktError(
      'UNAUTHORIZED',
      `Linear refused: ${error.message.replace(/\.$/, '')}. Your key or sign-in can’t do this. Connect one with access to that team in Settings › Connections. Nothing was changed.`,
    );
  return new StruktError('UNAVAILABLE', `Linear: ${error.message}`);
}

/** Linear as a tracker, over its GraphQL API with a personal API key from the Keychain. */
export function createLinearProvider(options: LinearOptions): TrackerProvider {
  const url = options.apiUrl ?? 'https://api.linear.app/graphql';

  /** The client id the last sign-in used, so refreshing uses the same app. */
  let clientId = options.oauthClientId;
  const CLIENT_ID_SECRET = 'linear.oauthClientId';
  // A client id kept by an earlier sign-in, so Settings can offer OAuth at once.
  if (!clientId && options.store)
    void options.secrets
      .get(CLIENT_ID_SECRET)
      .then((id) => {
        clientId ??= id;
      })
      .catch(() => {});

  /** An API key as is, or an OAuth access token as a bearer token. */
  async function authorization(): Promise<string> {
    const key = await options.secrets.get(SECRET_NAMES.linearApiKey);
    if (key) return key;
    clientId ??= await options.secrets.get(CLIENT_ID_SECRET);
    const token = await oauthAccessToken({
      secrets: options.secrets,
      ...(options.store ? { store: options.store } : {}),
      ...(clientId ? { clientId } : {}),
      ...(options.tokenUrl ? { tokenUrl: options.tokenUrl } : {}),
      ...(options.fetch ? { fetch: options.fetch } : {}),
    });
    if (token) return `Bearer ${token}`;
    throw new StruktError(
      'UNAUTHORIZED',
      'Linear isn’t connected. Sign in or add an API key in Settings › Connections.',
    );
  }

  type LinearTeam = {
    id: string;
    name: string;
    key: string;
    labels: { nodes: { id: string; name: string }[] };
  };
  async function teams(): Promise<LinearTeam[]> {
    const { teams: found } = await gql<{ teams: { nodes: LinearTeam[] } }>('Teams');
    return found.nodes;
  }

  /** Who the key signs in as, read once: an item's assignee is marked as you by it. */
  let viewerIdKnown: string | undefined;
  async function viewerId(): Promise<string | undefined> {
    if (viewerIdKnown) return viewerIdKnown;
    try {
      viewerIdKnown = (await gql<{ viewer: { id: string } }>('Viewer')).viewer.id;
    } catch {
      // Marking you is a nicety: the item still reads without it.
    }
    return viewerIdKnown;
  }

  /** One `issueUpdate` with these fields. A refusal says what you tried and that nothing changed. */
  async function update(key: string, input: Record<string, unknown>, what: string): Promise<void> {
    const { issueUpdate } = await gql<{ issueUpdate: { success: boolean } }>('UpdateIssue', {
      id: key,
      input,
    });
    if (!issueUpdate.success)
      throw new StruktError('UNAVAILABLE', `Linear didn't ${what} ${key}. Nothing was changed.`);
  }

  async function gql<T>(operation: LinearOperation, variables: Record<string, unknown> = {}): Promise<T> {
    const key = await authorization();
    const { data } = await requestJson<{
      data?: T;
      errors?: LinearGqlError[];
    }>({
      fetch: options.fetch,
      service: 'Linear',
      url,
      method: 'POST',
      headers: { authorization: key },
      body: { query: QUERIES[operation], operationName: operation, variables },
      // Linear sends some GraphQL errors (a used-up limit, a revoked key) with HTTP 400.
      explain: ({ body }) => {
        const first = (body as { errors?: LinearGqlError[] } | undefined)?.errors?.[0];
        return first && typeof first.message === 'string' ? linearError(first) : undefined;
      },
      // Reads are asked again after a dropped connection; changes are not.
      retry: QUERIES[operation].startsWith('query '),
    });
    const error = data.errors?.[0];
    if (error) throw linearError(error);
    if (!data.data) throw new StruktError('UNAVAILABLE', 'Linear sent an empty answer.');
    return data.data;
  }

  return {
    id: LINEAR_ID,
    displayName: 'Linear',
    capabilities: new Set([
      'comment',
      'setStatus',
      'search',
      'createItem',
      'setPriority',
      'setTitle',
      'setAssignee',
    ]),
    ...(options.store
      ? {
          oauth: {
            async signIn({ clientId: given, openUrl, onUrl }) {
              const id = given ?? clientId ?? (await options.secrets.get(CLIENT_ID_SECRET));
              if (!id)
                throw new StruktError(
                  'INVALID_INPUT',
                  'Give the client id of your Linear OAuth app (Linear › Settings › API › OAuth applications), with http://127.0.0.1 as a redirect.',
                );
              await signInWithLinear({
                clientId: id,
                store: options.store!,
                openUrl,
                ...(onUrl ? { onUrl } : {}),
                ...(options.authorizeUrl ? { authorizeUrl: options.authorizeUrl } : {}),
                ...(options.tokenUrl ? { tokenUrl: options.tokenUrl } : {}),
                ...(options.fetch ? { fetch: options.fetch } : {}),
              });
              clientId = id;
              await options.store!.set(CLIENT_ID_SECRET, id);
            },
            async signOut() {
              await options.store!.delete(LINEAR_OAUTH_SECRET);
            },
            configured: () => Boolean(clientId),
          },
        }
      : {}),
    async mentions(since: number): Promise<TrackerMention[]> {
      const { notifications } = await gql<{ notifications: { nodes: LinearNotification[] } }>('Mentions', {
        first: 50,
        since: new Date(since).toISOString(),
      });
      return mentionsOf(notifications.nodes);
    },
    async whoami() {
      const { viewer } = await gql<{ viewer: { name: string; email: string } }>('Viewer');
      return { name: viewer.email || viewer.name };
    },
    async listAssigned(opts = {}) {
      const items: WorkItem[] = [];
      let after: string | null = null;
      const doneSince = new Date(Date.now() - (options.doneWindowDays ?? 14) * 86_400_000).toISOString();
      for (let page = 0; page < 50; page++) {
        const data: {
          viewer: {
            assignedIssues: {
              nodes: LinearIssue[];
              pageInfo: { hasNextPage: boolean; endCursor: string | null };
            };
          };
        } = await gql('AssignedIssues', {
          first: options.pageSize ?? 100,
          after,
          doneSince,
          ...(opts.updatedSince ? { updatedSince: opts.updatedSince.toISOString() } : {}),
        });
        const { nodes, pageInfo } = data.viewer.assignedIssues;
        items.push(...nodes.map(toWorkItem));
        if (!pageInfo.hasNextPage || !pageInfo.endCursor) break;
        after = pageInfo.endCursor;
      }
      return items;
    },
    async getItem(key) {
      const { issue } = await gql<{ issue: LinearIssueDetail | null }>('Issue', { id: key });
      if (!issue) throw new StruktError('NOT_FOUND', `${key} isn't in Linear.`);
      const detail: WorkItemDetail = {
        ...toWorkItem(issue),
        description: issue.description ?? '',
        ...(issue.project ? { project: { id: issue.project.id, name: issue.project.name } } : {}),
        comments: issue.comments.nodes.map((c) => ({
          id: c.id,
          author: c.user?.name ?? 'Linear',
          body: c.body,
          createdAt: new Date(c.createdAt),
        })),
        children: issue.children.nodes.map(ref),
        assignee: issue.assignee ? userOf(issue.assignee, await viewerId()) : null,
      };
      return detail;
    },
    async statuses(container) {
      if (!container) throw new StruktError('INVALID_INPUT', 'Linear lists statuses per team.');
      const { team } = await gql<{
        team: { states: { nodes: { id: string; name: string; type: string; position: number }[] } } | null;
      }>('TeamStates', { teamId: container });
      if (!team) throw new StruktError('NOT_FOUND', 'That Linear team is gone.');
      return [...team.states.nodes].sort((a, b) => a.position - b.position).map(status);
    },
    async setStatus(key, statusId) {
      const { issueUpdate } = await gql<{ issueUpdate: { success: boolean } }>('UpdateIssueState', {
        id: key,
        stateId: statusId,
      });
      if (!issueUpdate.success) throw new StruktError('UNAVAILABLE', `Linear didn't move ${key}.`);
    },
    async setPriority(key, priority) {
      await update(
        key,
        { priority: priority ? LINEAR_PRIORITY_NUMBER[priority] : 0 },
        'change the priority of',
      );
    },
    async setTitle(key, title) {
      await update(key, { title }, 'rename');
    },
    async assignees(container) {
      if (!container) throw new StruktError('INVALID_INPUT', 'Linear lists people per team.');
      const { viewer, team } = await gql<{
        viewer: { id: string };
        team: { members: { nodes: LinearUser[] } } | null;
      }>('TeamMembers', { teamId: container });
      if (!team) throw new StruktError('NOT_FOUND', 'That Linear team is gone.');
      viewerIdKnown = viewer.id;
      const people = team.members.nodes.filter((u) => u.active !== false).map((u) => userOf(u, viewer.id));
      // You first, then by name.
      return people.sort(
        (a, b) => Number(Boolean(b.me)) - Number(Boolean(a.me)) || a.name.localeCompare(b.name),
      );
    },
    async setAssignee(key, userId) {
      await update(key, { assigneeId: userId }, 'assign');
    },
    async comment(key, markdown) {
      const { commentCreate } = await gql<{ commentCreate: { success: boolean } }>('CreateComment', {
        issueId: key,
        body: markdown,
      });
      if (!commentCreate.success)
        throw new StruktError('UNAVAILABLE', `Linear didn't add the comment to ${key}.`);
    },
    async deleteComment(key, commentId) {
      const { commentDelete } = await gql<{ commentDelete: { success: boolean } }>('DeleteComment', {
        id: commentId,
      });
      if (!commentDelete.success)
        throw new StruktError('UNAVAILABLE', `Linear didn't remove the comment from ${key}.`);
    },
    async containers() {
      return (await teams()).map((t) => ({
        id: t.id,
        name: t.name,
        key: t.key,
        labels: t.labels.nodes.map((l) => l.name).sort((a, b) => a.localeCompare(b)),
      }));
    },
    async createItem(item) {
      const all = await teams();
      const team =
        all.find((t) => t.id === item.container || t.key === item.container) ??
        (!item.container && all.length === 1 ? all[0] : undefined);
      if (!team) throw new StruktError('INVALID_INPUT', 'Pick the Linear team the issue goes to.');
      const wanted = new Set(item.labels.map((l) => l.toLowerCase()));
      const labelIds = team.labels.nodes.filter((l) => wanted.has(l.name.toLowerCase())).map((l) => l.id);
      const { issueCreate } = await gql<{ issueCreate: { success: boolean; issue: LinearRef | null } }>(
        'CreateIssue',
        {
          teamId: team.id,
          title: item.title,
          description: item.description,
          ...(labelIds.length ? { labelIds } : {}),
        },
      );
      if (!issueCreate.success || !issueCreate.issue)
        throw new StruktError('UNAVAILABLE', "Linear didn't create the issue.");
      return ref(issueCreate.issue);
    },
    parseKey(text) {
      const link = text.match(/linear\.app\/[^/\s]+\/issue\/([A-Za-z][A-Za-z0-9]*-\d+)/i);
      if (link) return link[1]!.toUpperCase();
      return text.match(KEY_PATTERN)?.[1] ?? null;
    },
  };
}

interface LinearNotification {
  id: string;
  category?: string;
  createdAt: string;
  actor?: { name: string } | null;
  issue?: { identifier: string; title: string; url: string } | null;
  comment?: { body: string; url: string } | null;
}

/** The categories the people inbox lists, as GitHub's mentions and assignments. */
const MENTION_CATEGORIES = new Set(['mentions', 'assignments']);

/** Linear notifications as people-inbox mentions, newest first. */
export function mentionsOf(nodes: readonly LinearNotification[]): TrackerMention[] {
  return nodes
    .filter((n) => n.issue && MENTION_CATEGORIES.has(n.category ?? ''))
    .map((n) => {
      const issue = n.issue!;
      const what = n.category === 'assignments' ? 'Assigned' : 'Mentioned';
      const body = n.comment?.body.replace(/\s+/g, ' ').trim();
      return {
        id: n.id,
        author: n.actor?.name ?? 'Linear',
        text: `${what} on ${issue.identifier} ${issue.title}${body ? `: ${body}` : ''}`.slice(0, 1000),
        url: n.comment?.url ?? issue.url,
        at: Date.parse(n.createdAt) || Date.now(),
      };
    })
    .sort((a, b) => b.at - a.at);
}
