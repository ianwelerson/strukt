import { memorySecrets, SECRET_NAMES } from '@strukt/providers';
import {
  startFakeServer,
  type FakeRequest,
  type FakeResponse,
  type FakeServer,
} from '@strukt/providers/testing';
import { readFileSync } from 'node:fs';

interface FixtureUser {
  accountId: string;
  displayName: string;
  emailAddress?: string;
  active: boolean;
  accountType: string;
}
interface FixtureStatus {
  id: string;
  name: string;
  statusCategory: { key: string };
}
interface FixtureIssue {
  id: string;
  key: string;
  project: string;
  summary: string;
  status: string;
  priority: string | null;
  assignee: string | null;
  labels: string[];
  parent: string | null;
  updated: string;
  description: unknown;
  links: {
    type: { name: string; inward: string; outward: string };
    inwardIssue?: string;
    outwardIssue?: string;
  }[];
  comments: { id: string; author: string; created: string; body: unknown }[];
}
interface Fixture {
  site: string;
  me: FixtureUser;
  users: FixtureUser[];
  projects: { id: string; key: string; name: string }[];
  statuses: FixtureStatus[];
  priorities: { id: string; name: string }[];
  labels: string[];
  issueTypes: { id: string; name: string; subtask: boolean }[];
  issues: FixtureIssue[];
}

export const SITE = 'https://acme.atlassian.net';
export const EMAIL = 'riley@acme.example';
export const TOKEN = 'ATATT-fixture-token-0000000000';

const load = (): Fixture =>
  JSON.parse(readFileSync(new URL('./fixtures/jira.json', import.meta.url), 'utf8')) as Fixture;

/** The Keychain entries a connected Jira has. */
export const jiraSecrets = (over: Partial<Record<'site' | 'email' | 'token', string | null>> = {}) => {
  const values: Record<string, string> = {};
  const site = over.site === undefined ? SITE : over.site;
  const email = over.email === undefined ? EMAIL : over.email;
  const token = over.token === undefined ? TOKEN : over.token;
  if (site) values[SECRET_NAMES.jiraSite] = site;
  if (email) values[SECRET_NAMES.jiraEmail] = email;
  if (token) values[SECRET_NAMES.jiraApiToken] = token;
  return memorySecrets(values);
};

export interface FakeJira extends FakeServer {
  state: Fixture;
  /** `METHOD /path` in the order they arrived. */
  calls: string[];
}

export interface FakeJiraOptions {
  /** Every answer is this instead (a 429, a redirect, an outage). */
  answer?: (req: FakeRequest) => FakeResponse | undefined;
  /** Writes are refused with a 403, as for an account without permission. */
  readOnly?: boolean;
}

/** What Strukt sends, read loosely. */
interface RequestBody {
  jql?: string;
  fields?: unknown;
  maxResults?: number;
  nextPageToken?: string;
  transition?: { id?: string };
  accountId?: string | null;
  body?: unknown;
}
interface IssueFields {
  summary?: string;
  priority?: { id: string } | null;
  project?: { id?: string };
  issuetype?: { id?: string };
  labels?: string[];
  description?: unknown;
}

const json = (body: unknown, status = 200): FakeResponse => ({ status, body });
const errors = (status: number, ...errorMessages: string[]): FakeResponse =>
  json({ errorMessages, errors: {} }, status);

/**
 * A fake Jira Cloud REST API v3 from the fixtures. It answers the endpoints Strukt calls, checks
 * Basic auth, pages JQL searches by nextPageToken and applies changes to its own copy. Only the
 * JQL Strukt writes is understood: issues assigned to you, and children of an issue.
 */
export async function startFakeJira(options: FakeJiraOptions = {}): Promise<FakeJira> {
  const state = load();
  const calls: string[] = [];
  const auth = `Basic ${Buffer.from(`${EMAIL}:${TOKEN}`).toString('base64')}`;
  const people = () => [state.me, ...state.users];
  const user = (id: string | null) => (id ? people().find((u) => u.accountId === id) : undefined);
  const issue = (key: string) =>
    state.issues.find((i) => i.key.toLowerCase() === key.toLowerCase() || i.id === key);
  const status = (id: string) => state.statuses.find((s) => s.id === id)!;
  const brief = (key: string) => {
    const i = issue(key)!;
    return { id: i.id, key: i.key, fields: { summary: i.summary, status: status(i.status) } };
  };

  function fieldsOf(i: FixtureIssue, wanted: string[]): Record<string, unknown> {
    const all: Record<string, unknown> = {
      summary: i.summary,
      status: status(i.status),
      priority: i.priority ? state.priorities.find((p) => p.id === i.priority) : null,
      parent: i.parent ? brief(i.parent) : null,
      labels: i.labels,
      issuelinks: i.links.map((l, n) => ({
        id: String(n + 1),
        type: l.type,
        ...(l.inwardIssue ? { inwardIssue: brief(l.inwardIssue) } : {}),
        ...(l.outwardIssue ? { outwardIssue: brief(l.outwardIssue) } : {}),
      })),
      project: state.projects.find((p) => p.id === i.project),
      updated: i.updated,
      description: i.description,
      assignee: user(i.assignee) ?? null,
    };
    return Object.fromEntries(wanted.filter((f) => f in all).map((f) => [f, all[f]]));
  }

  const touch = (i: FixtureIssue) => {
    i.updated = new Date().toISOString().replace('Z', '+0000');
  };

  const handler = (req: FakeRequest): FakeResponse => {
    calls.push(`${req.method} ${req.path}`);
    const over = options.answer?.(req);
    if (over) return over;
    if (req.headers.authorization !== auth)
      return errors(401, 'Client must be authenticated to access this resource.');
    const write = req.method !== 'GET' && req.path !== '/rest/api/3/search/jql';
    if (write && options.readOnly)
      return errors(403, 'You do not have permission to edit issues in this project.');
    const body = (req.body ?? {}) as RequestBody;
    const p = req.path;
    let m: RegExpExecArray | null;

    if (p === '/rest/api/3/myself' && req.method === 'GET') return json(state.me);

    if (p === '/rest/api/3/search/jql' && req.method === 'POST') {
      const jql = String(body.jql ?? '');
      const fields = (body.fields as string[] | undefined) ?? ['id'];
      let found: FixtureIssue[];
      const parent = /parent = "([^"]+)"/.exec(jql);
      if (jql.startsWith('assignee = currentUser()'))
        found = state.issues
          .filter((i) => i.assignee === state.me.accountId)
          .sort((a, b) => Date.parse(b.updated) - Date.parse(a.updated));
      else if (parent) found = state.issues.filter((i) => i.parent === parent[1]);
      else return errors(400, `The fake doesn't understand: ${jql}`);
      const start = Number(body.nextPageToken ?? 0);
      const size = Number(body.maxResults ?? 50);
      const page = found.slice(start, start + size);
      const more = start + size < found.length;
      return json({
        issues: page.map((i) => ({ id: i.id, key: i.key, fields: fieldsOf(i, fields) })),
        ...(more ? { nextPageToken: String(start + size) } : {}),
        isLast: !more,
      });
    }

    if ((m = /^\/rest\/api\/3\/issue\/([^/]+)$/.exec(p))) {
      const i = issue(decodeURIComponent(m[1]!));
      if (!i) return errors(404, 'Issue does not exist or you do not have permission to see it.');
      if (req.method === 'GET') {
        const fields = (req.query.get('fields') ?? '').split(',').filter(Boolean);
        return json({ id: i.id, key: i.key, fields: fieldsOf(i, fields) });
      }
      if (req.method === 'PUT') {
        const f = (body.fields ?? {}) as IssueFields;
        if (f.summary !== undefined) i.summary = f.summary;
        if ('priority' in f) {
          if (f.priority === null) i.priority = null;
          else if (!state.priorities.some((x) => x.id === f.priority!.id))
            return json(
              { errorMessages: [], errors: { priority: 'The priority selected is invalid.' } },
              400,
            );
          else i.priority = f.priority!.id;
        }
        touch(i);
        return { status: 204 };
      }
    }

    if ((m = /^\/rest\/api\/3\/issue\/([^/]+)\/comment$/.exec(p))) {
      const i = issue(decodeURIComponent(m[1]!));
      if (!i) return errors(404, 'Issue does not exist or you do not have permission to see it.');
      if (req.method === 'GET') {
        const startAt = Number(req.query.get('startAt') ?? 0);
        const max = Number(req.query.get('maxResults') ?? 100);
        const list = [...i.comments].sort((a, b) => Date.parse(a.created) - Date.parse(b.created));
        return json({
          startAt,
          maxResults: max,
          total: list.length,
          comments: list.slice(startAt, startAt + max).map((c) => ({ ...c, author: user(c.author) })),
        });
      }
      if (req.method === 'POST') {
        const c = {
          id: String(40000 + i.comments.length + 1),
          author: state.me.accountId,
          created: new Date().toISOString().replace('Z', '+0000'),
          body: body.body,
        };
        i.comments.push(c);
        return json({ ...c, author: state.me }, 201);
      }
    }

    if ((m = /^\/rest\/api\/3\/issue\/([^/]+)\/comment\/([^/]+)$/.exec(p)) && req.method === 'DELETE') {
      const i = issue(decodeURIComponent(m[1]!));
      const at = i?.comments.findIndex((c) => c.id === m![2]) ?? -1;
      if (!i || at < 0) return errors(404, 'Can not find a comment for the id.');
      i.comments.splice(at, 1);
      return { status: 204 };
    }

    if ((m = /^\/rest\/api\/3\/issue\/([^/]+)\/transitions$/.exec(p))) {
      const i = issue(decodeURIComponent(m[1]!));
      if (!i) return errors(404, 'Issue does not exist or you do not have permission to see it.');
      // The workflow: from Done or Won't Do only Reopen (to To Do); from anywhere else, any status.
      const finished = status(i.status).statusCategory.key === 'done';
      const transitions = finished
        ? [{ id: '91', name: 'Reopen', isAvailable: true, to: status('1') }]
        : state.statuses
            .filter((s) => s.id !== i.status)
            .map((s) => ({ id: `t-${s.id}`, name: `Move to ${s.name}`, isAvailable: true, to: s }));
      if (req.method === 'GET') return json({ transitions });
      if (req.method === 'POST') {
        const t = transitions.find((x) => x.id === body.transition?.id);
        if (!t) return errors(400, `Transition id '${body.transition?.id}' is not valid for this issue.`);
        i.status = t.to.id;
        touch(i);
        return { status: 204 };
      }
    }

    if ((m = /^\/rest\/api\/3\/issue\/([^/]+)\/assignee$/.exec(p)) && req.method === 'PUT') {
      const i = issue(decodeURIComponent(m[1]!));
      if (!i) return errors(404, 'Issue does not exist or you do not have permission to see it.');
      if (body.accountId !== null && !user(body.accountId ?? null))
        return json(
          { errorMessages: [], errors: { assignee: `User '${body.accountId}' does not exist.` } },
          400,
        );
      i.assignee = body.accountId ?? null;
      touch(i);
      return { status: 204 };
    }

    if (p === '/rest/api/3/user/assignable/search' && req.method === 'GET') {
      if (
        !state.projects.some((x) => x.id === req.query.get('project') || x.key === req.query.get('project'))
      )
        return errors(404, 'No project could be found.');
      return json(people());
    }

    if (p === '/rest/api/3/project/search' && req.method === 'GET') {
      const startAt = Number(req.query.get('startAt') ?? 0);
      const max = Number(req.query.get('maxResults') ?? 50);
      const values = state.projects.slice(startAt, startAt + max);
      return json({
        startAt,
        maxResults: max,
        total: state.projects.length,
        isLast: startAt + max >= state.projects.length,
        values,
      });
    }

    if ((m = /^\/rest\/api\/3\/project\/([^/]+)\/statuses$/.exec(p)) && req.method === 'GET') {
      if (!state.projects.some((x) => x.id === m![1] || x.key === m![1]))
        return errors(404, 'No project could be found.');
      // Two issue types sharing most statuses, as Jira answers.
      return json([
        { id: '10011', name: 'Task', subtask: false, statuses: state.statuses },
        { id: '10010', name: 'Epic', subtask: false, statuses: state.statuses.slice(0, 2) },
      ]);
    }

    if (p === '/rest/api/3/priority/search' && req.method === 'GET')
      return json({
        startAt: 0,
        maxResults: 100,
        total: state.priorities.length,
        isLast: true,
        values: state.priorities,
      });

    if (p === '/rest/api/3/label' && req.method === 'GET')
      return json({
        startAt: 0,
        maxResults: 1000,
        total: state.labels.length,
        isLast: true,
        values: state.labels,
      });

    if ((m = /^\/rest\/api\/3\/issue\/createmeta\/([^/]+)\/issuetypes$/.exec(p)) && req.method === 'GET')
      return json({
        startAt: 0,
        maxResults: 100,
        total: state.issueTypes.length,
        issueTypes: state.issueTypes,
      });

    if (p === '/rest/api/3/issue' && req.method === 'POST') {
      const f = (body.fields ?? {}) as IssueFields;
      const project = state.projects.find((x) => x.id === f.project?.id);
      if (!project || !f.summary || !f.issuetype?.id)
        return json({ errorMessages: [], errors: { project: 'project is required' } }, 400);
      const n = state.issues.filter((i) => i.project === project.id).length + 100;
      const made: FixtureIssue = {
        id: String(50000 + n),
        key: `${project.key}-${n}`,
        project: project.id,
        summary: f.summary,
        status: '1',
        priority: '3',
        assignee: null,
        labels: f.labels ?? [],
        parent: null,
        updated: new Date().toISOString().replace('Z', '+0000'),
        description: f.description ?? null,
        links: [],
        comments: [],
      };
      state.issues.push(made);
      return json({ id: made.id, key: made.key, self: `${SITE}/rest/api/3/issue/${made.id}` }, 201);
    }

    return errors(404, `The fake has nothing at ${req.method} ${p}.`);
  };

  const server = await startFakeServer(handler);
  return Object.assign(server, { state, calls });
}
