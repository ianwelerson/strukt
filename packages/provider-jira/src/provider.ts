/**
 * Jira Cloud as a tracker (experimental, ADR 0034), over its REST API v3 with Basic auth: the
 * Atlassian account email and an API token, both read from the Keychain with the site address.
 *
 * Reference: https://developer.atlassian.com/cloud/jira/platform/rest/v3/
 * Basic auth: https://developer.atlassian.com/cloud/jira/platform/basic-auth-for-rest-apis/
 * Rate limits (429 with Retry-After): https://developer.atlassian.com/cloud/jira/platform/rate-limiting/
 *
 * Endpoints used, each checked against Atlassian's published OpenAPI document for v3:
 * - GET  /rest/api/3/myself                                   whoami, and marking you as an assignee
 * - POST /rest/api/3/search/jql                               assigned issues and children, paged by nextPageToken
 * - GET  /rest/api/3/issue/{key}?fields=…                     one issue
 * - GET  /rest/api/3/issue/{key}/comment?orderBy=created      its comments
 * - POST /rest/api/3/issue/{key}/comment                      a comment, its body in ADF
 * - DELETE /rest/api/3/issue/{key}/comment/{id}               taking a comment back
 * - GET  /rest/api/3/issue/{key}/transitions                  where the issue can move now
 * - POST /rest/api/3/issue/{key}/transitions                  moving it (statuses change only by transitions)
 * - PUT  /rest/api/3/issue/{key}                              summary and priority
 * - PUT  /rest/api/3/issue/{key}/assignee                     the assignee, null for no one
 * - GET  /rest/api/3/user/assignable/search?project=…         who an issue in a project can go to
 * - GET  /rest/api/3/project/search                           projects, paged by startAt and isLast
 * - GET  /rest/api/3/project/{id}/statuses                    a project's statuses, per issue type
 * - GET  /rest/api/3/priority/search                          the site's priorities
 * - GET  /rest/api/3/label                                    the site's labels
 * - GET  /rest/api/3/issue/createmeta/{project}/issuetypes    the issue types a project can create
 * - POST /rest/api/3/issue                                    a new issue
 *
 * Left out: mentions. The tracker interface has no mentions call, and Jira has no feed of them,
 * only a JQL search over comment text.
 */
import {
  KEY_PATTERN,
  normalizeStatus,
  requestJson,
  SECRET_NAMES,
  type ExperimentalProvider,
  type Fetch,
  type ItemRef,
  type PriorityLevel,
  type ProviderManifest,
  type SecretSource,
  type TrackerContainer,
  type TrackerPriority,
  type TrackerProvider,
  type TrackerStatus,
  type TrackerUser,
  type WorkItem,
  type WorkItemDetail,
} from '@strukt/providers';
import { StruktError } from '@strukt/shared';
import { adfToMarkdown, markdownToAdf } from './adf';

export const JIRA_ID = 'jira';

export const JIRA_MANIFEST: ProviderManifest<'tracker'> = {
  kind: 'tracker',
  id: JIRA_ID,
  displayName: 'Jira',
  description: 'Tracker: assigned issues, transitions, comments and fields, on Jira Cloud',
  auth: 'api_key',
  authMethods: ['api_key'],
  secret: SECRET_NAMES.jiraApiToken,
  accountFields: [
    {
      id: 'site',
      label: 'Site',
      placeholder: 'https://your-team.atlassian.net',
      secret: SECRET_NAMES.jiraSite,
    },
    { id: 'email', label: 'Email', placeholder: 'you@example.com', secret: SECRET_NAMES.jiraEmail },
  ],
  tested: false,
  stability: 'experimental',
};

export interface JiraOptions {
  secrets: SecretSource;
  /**
   * Where requests go instead of the site (tests point it at a fake server). Links still use
   * the site you connected.
   */
  apiUrl?: string;
  fetch?: Fetch;
  /** Issues per page of a search (default 100, Jira's own limit). */
  pageSize?: number;
  /** Finished issues stay listed this long (default 14 days). */
  doneWindowDays?: number;
}

/** The experimental definition: built only once its switch is on (ADR 0034). */
export function jiraDefinition(options: JiraOptions): ExperimentalProvider<'tracker'> {
  return { manifest: JIRA_MANIFEST, create: () => createJiraProvider(options) };
}

/**
 * A Jira site address as Strukt keeps it: `https://` and the host, nothing else. `acme.atlassian.net`
 * gains `https://`. Plain http, a user name, a password or no dot in the host is not a site.
 */
export function jiraSite(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  let url: URL;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.username || url.password || !url.hostname.includes('.')) return null;
  return url.origin;
}

// ---------------------------------------------------------------------------------------------
// Jira's shapes, as far as Strukt reads them

interface JiraStatus {
  id: string;
  name: string;
  statusCategory?: { key?: string | null } | null;
}
interface JiraUser {
  accountId: string;
  displayName?: string | null;
  emailAddress?: string | null;
  active?: boolean | null;
  accountType?: string | null;
}
interface JiraIssueRef {
  id?: string;
  key: string;
  fields?: { summary?: string | null } | null;
}
interface JiraLink {
  type?: { name?: string | null; inward?: string | null } | null;
  inwardIssue?: JiraIssueRef | null;
  outwardIssue?: JiraIssueRef | null;
}
export interface JiraIssue {
  id: string;
  key: string;
  fields: {
    summary?: string | null;
    status?: JiraStatus | null;
    priority?: { id: string; name: string } | null;
    parent?: JiraIssueRef | null;
    labels?: string[] | null;
    issuelinks?: JiraLink[] | null;
    project?: { id: string; key: string; name?: string | null } | null;
    updated?: string | null;
    description?: unknown;
    assignee?: JiraUser | null;
  };
}
interface JiraComment {
  id: string;
  author?: JiraUser | null;
  body?: unknown;
  created: string;
}
interface JiraTransition {
  id: string;
  name: string;
  isAvailable?: boolean;
  to: JiraStatus;
}
interface JiraPriority {
  id: string;
  name: string;
}
interface JiraProject {
  id: string;
  key: string;
  name: string;
}

/** The fields a row on the board needs. Nothing more is fetched while polling. */
export const LIST_FIELDS = [
  'summary',
  'status',
  'priority',
  'parent',
  'labels',
  'issuelinks',
  'project',
  'updated',
] as const;
const DETAIL_FIELDS = [...LIST_FIELDS, 'description', 'assignee'] as const;

// ---------------------------------------------------------------------------------------------
// Reading Jira's values

/**
 * A Jira priority name as a level. Jira's defaults are Highest, High, Medium, Low and Lowest;
 * older sites have Blocker, Critical, Major, Minor and Trivial. Unknown names are no level.
 */
export function priorityLevelOf(name: string): PriorityLevel | undefined {
  const n = name.trim().toLowerCase();
  if (/^(highest|blocker|critical|urgent|p0|p1)\b/.test(n)) return 'urgent';
  if (/^(high|major|p2)\b/.test(n)) return 'high';
  if (/^(medium|normal|p3)\b/.test(n)) return 'medium';
  if (/^(low|lowest|minor|trivial|p4|p5)\b/.test(n)) return 'low';
  return undefined;
}

/** Names tried first when Strukt sets a level, best fit first. */
const PRIORITY_NAMES: Record<PriorityLevel, string[]> = {
  urgent: ['highest', 'urgent', 'blocker', 'critical'],
  high: ['high', 'major'],
  medium: ['medium', 'normal'],
  low: ['low', 'minor', 'lowest', 'trivial'],
};

const priorityOf = (p: { name: string } | null | undefined): TrackerPriority | undefined => {
  const level = p ? priorityLevelOf(p.name) : undefined;
  return level ? { level, name: p!.name } : undefined;
};

const statusOf = (s: JiraStatus): TrackerStatus => ({
  id: s.id,
  name: s.name,
  // Jira's categories: new (To Do), indeterminate (In Progress), done. The name tells review,
  // backlog and canceled apart.
  type: normalizeStatus({
    type: s.statusCategory?.key === 'new' ? null : s.statusCategory?.key,
    name: s.name,
  }),
});

const userOf = (u: JiraUser, me?: string): TrackerUser => ({
  id: u.accountId,
  name: u.displayName || u.emailAddress || u.accountId,
  ...(u.emailAddress ? { email: u.emailAddress } : {}),
  ...(me && u.accountId === me ? { me: true } : {}),
});

/** Jira's error answer: `{ errorMessages: [], errors: { field: message } }`. */
function messagesOf(body: unknown): string {
  if (!body || typeof body !== 'object') return '';
  const b = body as { errorMessages?: unknown; errors?: unknown; message?: unknown };
  const list = [
    ...(Array.isArray(b.errorMessages) ? b.errorMessages : []),
    ...(b.errors && typeof b.errors === 'object' ? Object.values(b.errors as Record<string, unknown>) : []),
    ...(typeof b.message === 'string' ? [b.message] : []),
  ].filter((m): m is string => typeof m === 'string' && m.trim() !== '');
  return list
    .map((m) => m.trim().replace(/\.$/, ''))
    .join('. ')
    .slice(0, 300);
}

/**
 * What a failed Jira answer means from your side. A rate limit (429 with Retry-After) is left to
 * the shared reading, which says how long to wait. `write` says nothing was changed.
 */
export function jiraError(status: number, body: unknown, write = false): StruktError | undefined {
  const said = messagesOf(body);
  const unchanged = write ? ' Nothing was changed.' : '';
  if (status === 401)
    return new StruktError(
      'UNAUTHORIZED',
      'Jira didn’t accept the email and API token. Connect it again with a new token in Settings › Connections.',
    );
  if (status === 403 || (status === 400 && /permission|not allowed|forbidden/i.test(said)))
    return new StruktError(
      'UNAUTHORIZED',
      `Jira refused${said ? `: ${said}` : ''}. Your Jira account doesn’t have permission for this.${unchanged}`,
    );
  if (status === 404)
    return new StruktError(
      'NOT_FOUND',
      `Jira has nothing there, or your account can’t see it${said ? `: ${said}` : ''}.`,
    );
  if (status === 400)
    return new StruktError('INVALID_INPUT', `Jira refused: ${said || 'a bad request'}.${unchanged}`);
  if (status === 409)
    return new StruktError('CONFLICT', `Someone changed it in Jira at the same time.${unchanged} Try again.`);
  return undefined;
}

/** Pages of projects read at most (100 each). */
const LIST_LIMIT = 50;

/** The site and the Authorization header, read from the Keychain once per call Strukt makes. */
interface Account {
  site: string;
  authorization: string;
}

/** Jira Cloud as a tracker. */
export function createJiraProvider(options: JiraOptions): TrackerProvider {
  /** The site last read, so links can be read back as keys without the Keychain. */
  let knownSite: string | null = null;
  /** Your account id, read once: an assignee is marked as you by it. */
  let myAccountId: string | undefined;

  async function account(): Promise<Account> {
    const [rawSite, email, token] = await Promise.all([
      options.secrets.get(SECRET_NAMES.jiraSite),
      options.secrets.get(SECRET_NAMES.jiraEmail),
      options.secrets.get(SECRET_NAMES.jiraApiToken),
    ]);
    if (!rawSite || !email || !token)
      throw new StruktError(
        'UNAUTHORIZED',
        'Jira isn’t connected. Add your site, email and API token in Settings › Connections.',
      );
    const site = jiraSite(rawSite);
    if (!site)
      throw new StruktError(
        'INVALID_INPUT',
        'That Jira site isn’t an https address. Use the one in your browser, like https://your-team.atlassian.net.',
      );
    knownSite = site;
    return {
      site,
      authorization: `Basic ${Buffer.from(`${email.trim()}:${token.trim()}`, 'utf8').toString('base64')}`,
    };
  }

  interface Call {
    method?: 'GET' | 'POST' | 'PUT' | 'DELETE';
    query?: Record<string, string | number | boolean | undefined>;
    body?: unknown;
    /** A POST that only reads (the JQL search): asked again after a dropped connection. */
    read?: boolean;
  }

  async function call<T>(a: Account, path: string, c: Call = {}): Promise<T> {
    const { site, authorization } = a;
    const method = c.method ?? 'GET';
    const write = method !== 'GET' && !c.read;
    const query = new URLSearchParams();
    for (const [k, v] of Object.entries(c.query ?? {})) if (v !== undefined) query.set(k, String(v));
    const qs = query.toString();
    const { data } = await requestJson<T>({
      fetch: options.fetch,
      service: 'Jira',
      url: `${(options.apiUrl ?? site).replace(/\/+$/, '')}${path}${qs ? `?${qs}` : ''}`,
      method,
      // The Authorization header holds the token: requestJson never follows a redirect with it.
      headers: { authorization },
      ...(c.body === undefined ? {} : { body: c.body }),
      explain: ({ status, body }) => jiraError(status, body, write),
      retry: !write,
    });
    return data;
  }

  const enc = encodeURIComponent;

  const ref = (site: string, i: JiraIssueRef): ItemRef => ({
    provider: JIRA_ID,
    key: i.key,
    url: `${site}/browse/${i.key}`,
    ...(i.fields?.summary ? { title: i.fields.summary } : {}),
  });

  function toWorkItem(site: string, i: JiraIssue): WorkItem {
    const f = i.fields;
    const priority = priorityOf(f.priority);
    // A Blocks link shown on this issue with the other issue inward reads "is blocked by" it.
    const blockedBy = (f.issuelinks ?? [])
      .filter((l) => l.inwardIssue && (l.type?.name === 'Blocks' || /blocked by/i.test(l.type?.inward ?? '')))
      .map((l) => ref(site, l.inwardIssue!));
    return {
      ref: ref(site, { key: i.key, fields: { summary: f.summary ?? i.key } }),
      title: f.summary ?? i.key,
      status: f.status ? statusOf(f.status) : { id: 'unknown', name: 'Unknown', type: 'todo' },
      ...(priority ? { priority } : {}),
      ...(f.parent ? { parent: ref(site, f.parent) } : {}),
      blockedBy,
      labels: f.labels ?? [],
      ...(f.project ? { container: f.project.id } : {}),
      updatedAt: new Date(f.updated ?? 0),
    };
  }

  /** Every issue a JQL query finds, page by page (POST /rest/api/3/search/jql). */
  async function search(
    a: Account,
    jql: string,
    fields: readonly string[],
    maxPages = 50,
  ): Promise<JiraIssue[]> {
    const issues: JiraIssue[] = [];
    let nextPageToken: string | undefined;
    for (let page = 0; page < maxPages; page++) {
      const data = await call<{ issues?: JiraIssue[]; nextPageToken?: string | null; isLast?: boolean }>(
        a,
        '/rest/api/3/search/jql',
        {
          method: 'POST',
          read: true,
          body: {
            jql,
            fields,
            maxResults: options.pageSize ?? 100,
            ...(nextPageToken ? { nextPageToken } : {}),
          },
        },
      );
      issues.push(...(data.issues ?? []));
      if (data.isLast !== false || !data.nextPageToken) break;
      nextPageToken = data.nextPageToken;
    }
    return issues;
  }

  async function me(a: Account): Promise<string | undefined> {
    if (myAccountId) return myAccountId;
    try {
      myAccountId = (await call<JiraUser>(a, '/rest/api/3/myself')).accountId;
    } catch {
      // Marking you is a nicety: the item still reads without it.
    }
    return myAccountId;
  }

  async function comments(a: Account, key: string): Promise<JiraComment[]> {
    const path = `/rest/api/3/issue/${enc(key)}/comment`;
    const first = await call<{ comments?: JiraComment[]; total?: number }>(a, path, {
      query: { orderBy: 'created', maxResults: 100 },
    });
    const total = first.total ?? 0;
    if (total <= 100) return first.comments ?? [];
    // A long thread: the newest hundred matter most.
    const last = await call<{ comments?: JiraComment[] }>(a, path, {
      query: { orderBy: 'created', maxResults: 100, startAt: total - 100 },
    });
    return last.comments ?? [];
  }

  async function projects(a: Account): Promise<JiraProject[]> {
    const out: JiraProject[] = [];
    for (let page = 0, startAt = 0; page < LIST_LIMIT; page++) {
      const data = await call<{ values?: JiraProject[]; isLast?: boolean }>(a, '/rest/api/3/project/search', {
        query: { startAt, maxResults: 100, orderBy: 'name' },
      });
      const values = data.values ?? [];
      out.push(...values);
      if (data.isLast !== false || !values.length) break;
      startAt += values.length;
    }
    return out;
  }

  async function labels(a: Account): Promise<string[]> {
    const out: string[] = [];
    for (let page = 0, startAt = 0; page < 5; page++) {
      const data = await call<{ values?: string[]; isLast?: boolean }>(a, '/rest/api/3/label', {
        query: { startAt, maxResults: 1000 },
      });
      const values = data.values ?? [];
      out.push(...values);
      if (data.isLast !== false || !values.length) break;
      startAt += values.length;
    }
    return out;
  }

  async function update(a: Account, key: string, fields: Record<string, unknown>): Promise<void> {
    await call(a, `/rest/api/3/issue/${enc(key)}`, { method: 'PUT', body: { fields } });
  }

  return {
    id: JIRA_ID,
    displayName: 'Jira',
    capabilities: new Set(['comment', 'setStatus', 'createItem', 'setPriority', 'setTitle', 'setAssignee']),

    async whoami() {
      const a = await account();
      const u = await call<JiraUser>(a, '/rest/api/3/myself');
      myAccountId = u.accountId;
      return { name: u.emailAddress || u.displayName || u.accountId };
    },

    async listAssigned(opts = {}) {
      const a = await account();
      const days = options.doneWindowDays ?? 14;
      // Open issues, and finished ones touched within the window. Minutes from now keep the
      // query free of your Jira time zone.
      let jql = `assignee = currentUser() AND (statusCategory != Done OR updated >= -${days}d)`;
      if (opts.updatedSince) {
        const minutes = Math.max(1, Math.ceil((Date.now() - opts.updatedSince.getTime()) / 60_000) + 1);
        jql += ` AND updated >= -${minutes}m`;
      }
      jql += ' ORDER BY updated DESC';
      return (await search(a, jql, LIST_FIELDS)).map((i) => toWorkItem(a.site, i));
    },

    async getItem(key) {
      const a = await account();
      const { site } = a;
      let issue: JiraIssue;
      try {
        issue = await call<JiraIssue>(a, `/rest/api/3/issue/${enc(key)}`, {
          query: { fields: DETAIL_FIELDS.join(',') },
        });
      } catch (error) {
        if (error instanceof StruktError && error.code === 'NOT_FOUND')
          throw new StruktError('NOT_FOUND', `${key} isn’t in Jira, or your account can’t see it.`);
        throw error;
      }
      const [thread, children, mine] = await Promise.all([
        comments(a, issue.key),
        search(a, `parent = "${issue.key.replace(/"/g, '')}" ORDER BY key ASC`, ['summary'], 1),
        issue.fields.assignee ? me(a) : Promise.resolve(undefined),
      ]);
      const detail: WorkItemDetail = {
        ...toWorkItem(site, issue),
        description: adfToMarkdown(issue.fields.description),
        assignee: issue.fields.assignee ? userOf(issue.fields.assignee, mine) : null,
        ...(issue.fields.project
          ? {
              project: {
                id: issue.fields.project.id,
                name: issue.fields.project.name ?? issue.fields.project.key,
              },
            }
          : {}),
        comments: thread.map((c) => ({
          id: c.id,
          author: c.author?.displayName || 'Jira',
          body: adfToMarkdown(c.body),
          createdAt: new Date(c.created),
        })),
        children: children.map((c) => ref(site, c)),
      };
      return detail;
    },

    async statuses(container) {
      const a = await account();
      if (!container) throw new StruktError('INVALID_INPUT', 'Jira lists statuses per project.');
      const types = await call<{ statuses?: JiraStatus[] }[]>(
        a,
        `/rest/api/3/project/${enc(container)}/statuses`,
      );
      // Each issue type has its own list: one entry per status, in the order first seen.
      const seen = new Map<string, TrackerStatus>();
      for (const t of types)
        for (const s of t.statuses ?? []) if (!seen.has(s.id)) seen.set(s.id, statusOf(s));
      return [...seen.values()];
    },

    async setStatus(key, statusId) {
      const a = await account();
      // Jira moves an issue only through a transition its workflow allows from where it is.
      const { transitions } = await call<{ transitions?: JiraTransition[] }>(
        a,
        `/rest/api/3/issue/${enc(key)}/transitions`,
      );
      const move = (transitions ?? []).find((t) => t.to.id === statusId && t.isAvailable !== false);
      if (!move) {
        const can = (transitions ?? []).filter((t) => t.isAvailable !== false).map((t) => t.to.name);
        throw new StruktError(
          'INVALID_INPUT',
          `Jira’s workflow can’t move ${key} to that status from where it is now.${
            can.length ? ` It can go to ${[...new Set(can)].join(', ')}.` : ''
          } Nothing was changed.`,
        );
      }
      await call(a, `/rest/api/3/issue/${enc(key)}/transitions`, {
        method: 'POST',
        body: { transition: { id: move.id } },
      });
    },

    async comment(key, markdown) {
      const a = await account();
      await call(a, `/rest/api/3/issue/${enc(key)}/comment`, {
        method: 'POST',
        body: { body: markdownToAdf(markdown) },
      });
    },

    async deleteComment(key, commentId) {
      const a = await account();
      await call(a, `/rest/api/3/issue/${enc(key)}/comment/${enc(commentId)}`, { method: 'DELETE' });
    },

    async setPriority(key, priority) {
      const a = await account();
      if (priority === null) return update(a, key, { priority: null });
      const data = await call<{ values?: JiraPriority[] }>(a, '/rest/api/3/priority/search', {
        query: { maxResults: 100 },
      });
      const all = data.values ?? [];
      const wanted = PRIORITY_NAMES[priority];
      const pick =
        wanted.map((n) => all.find((p) => p.name.toLowerCase() === n)).find(Boolean) ??
        all.find((p) => priorityLevelOf(p.name) === priority);
      if (!pick)
        throw new StruktError(
          'INVALID_INPUT',
          `Jira has no priority for ${priority} on this site. Nothing was changed.`,
        );
      await update(a, key, { priority: { id: pick.id } });
    },

    async setTitle(key, title) {
      const a = await account();
      await update(a, key, { summary: title });
    },

    async assignees(container) {
      const a = await account();
      if (!container) throw new StruktError('INVALID_INPUT', 'Jira lists people per project.');
      const [people, mine] = await Promise.all([
        call<JiraUser[]>(a, '/rest/api/3/user/assignable/search', {
          query: { project: container, maxResults: 100 },
        }),
        me(a),
      ]);
      return people
        .filter((u) => u.active !== false && (u.accountType ?? 'atlassian') === 'atlassian')
        .map((u) => userOf(u, mine))
        .sort((a, b) => Number(Boolean(b.me)) - Number(Boolean(a.me)) || a.name.localeCompare(b.name));
    },

    async setAssignee(key, userId) {
      const a = await account();
      await call(a, `/rest/api/3/issue/${enc(key)}/assignee`, { method: 'PUT', body: { accountId: userId } });
    },

    async containers(): Promise<TrackerContainer[]> {
      const a = await account();
      const [all, offered] = await Promise.all([projects(a), labels(a)]);
      const sorted = [...offered].sort((a, b) => a.localeCompare(b));
      return all.map((p) => ({ id: p.id, name: p.name, key: p.key, labels: sorted }));
    },

    async createItem(item) {
      const a = await account();
      const all = await projects(a);
      const project =
        all.find((p) => p.id === item.container || p.key === item.container) ??
        (!item.container && all.length === 1 ? all[0] : undefined);
      if (!project) throw new StruktError('INVALID_INPUT', 'Pick the Jira project the issue goes to.');
      const { issueTypes } = await call<{
        issueTypes?: { id: string; name: string; subtask?: boolean }[];
      }>(a, `/rest/api/3/issue/createmeta/${enc(project.id)}/issuetypes`, { query: { maxResults: 100 } });
      const types = (issueTypes ?? []).filter((t) => !t.subtask);
      const type = types.find((t) => t.name.toLowerCase() === 'task') ?? types[0];
      if (!type)
        throw new StruktError('INVALID_INPUT', `${project.name} has no issue type you can create in Jira.`);
      // Jira labels can't hold spaces. Only labels the site already has are kept.
      const known = new Map((await labels(a)).map((l) => [l.toLowerCase(), l]));
      const chosen = item.labels
        .map((l) => known.get(l.toLowerCase()))
        .filter((l): l is string => Boolean(l));
      const made = await call<{ id: string; key: string }>(a, '/rest/api/3/issue', {
        method: 'POST',
        body: {
          fields: {
            project: { id: project.id },
            issuetype: { id: type.id },
            summary: item.title,
            description: markdownToAdf(item.description),
            ...(chosen.length ? { labels: [...new Set(chosen)] } : {}),
          },
        },
      });
      return ref(a.site, { key: made.key, fields: { summary: item.title } });
    },

    parseKey(text) {
      const trimmed = text.trim();
      // A link on a Jira site: /browse/ABC-123, or a board with ?selectedIssue=ABC-123.
      const link = trimmed.match(
        /https?:\/\/([^/\s]+)\/(?:[^\s]*?\/)?(?:browse\/|[^\s]*?[?&]selectedIssue=)([A-Za-z][A-Za-z0-9_]*-\d+)/i,
      );
      if (link) {
        const host = link[1]!.toLowerCase();
        const own = knownSite ? new URL(knownSite).host.toLowerCase() : null;
        if (host === own || /\.(atlassian\.net|jira\.com)$/.test(host)) return link[2]!.toUpperCase();
      }
      // A link anywhere else is someone else's.
      if (/^https?:\/\/\S+$/i.test(trimmed)) return null;
      return trimmed.match(KEY_PATTERN)?.[1] ?? null;
    },
  };
}
