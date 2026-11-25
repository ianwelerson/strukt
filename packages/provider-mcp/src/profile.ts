/**
 * What an MCP server really offers, read from its own tools and resources: its category, the
 * tools that only read and the ones that change things, lookups the server didn't mark, what a
 * dashboard can read, its resources and how it signs in. Pure and local: no call to the server,
 * no AI tokens. The server's marks (`readOnlyHint`, `destructiveHint`) are hints from a server
 * you confirmed, so a tool without one is never treated as safe to call unasked.
 */
import { categoryOf, guessCategory, type CategoryId } from './categories';
import type { McpResource, McpTool } from './connect';

/** How one tool reads to Strukt. */
export interface ProfileTool {
  name: string;
  /** Its name for people: the server's title, else the name in words. */
  label: string;
  /** The first sentence of its description, when it has one. */
  description: string;
  /**
   * `read`: the server marks it read-only. `write`: the server marks it as changing things, or
   * gives no mark and its name isn't a lookup. `lookup`: no mark, but its name reads (get, list,
   * search). Lookups and writes ask first.
   */
  kind: 'read' | 'write' | 'lookup';
  /** The server marks it as able to delete or overwrite. */
  destructive: boolean;
  /** Arguments it can't run without. */
  required: string[];
}

/** One thing the server lets you do, in the words of its kind ("Create issues"). */
export interface ProfileOperation {
  id: string;
  label: string;
  /** The tools that do it. */
  tools: string[];
  /** It changes something, so it asks first. */
  write: boolean;
}

/** A tool or resource a dashboard can read on its own timer. */
export interface ProfileSource {
  /** The tool's name, or the resource's URI. */
  ref: string;
  label: string;
  kind: 'tool' | 'resource';
  /** Not marked read-only by the server: the dashboard asks you before it calls it. */
  asksFirst: boolean;
}

/** How the server signs in, as its config and Keychain entries say. */
export interface ProfileSignIn {
  /** `oauth`: through the browser. `header`: a token header. `env`: secret variables. */
  kind: 'oauth' | 'header' | 'env' | 'none';
  /** The secrets it reads from the Keychain, by name. */
  secrets: string[];
  /** The scopes the server granted at sign-in, when it reports them. */
  scopes: string[];
}

export interface McpProfile {
  category: CategoryId;
  /** Where the category came from: its tools and resources, or only its name. */
  categoryFrom: 'tools' | 'name';
  /** The server's own words about itself, when it gives them. */
  description: string | null;
  reads: ProfileTool[];
  writes: ProfileTool[];
  lookups: ProfileTool[];
  /** What it lets you do, in its kind's words. Only what its tools really do. */
  operations: ProfileOperation[];
  /** Places its data is organised in (workspaces, teams, projects), with the tool that lists each. */
  containers: { label: string; tool: string }[];
  /** Tools and resources a dashboard can read. */
  dashboard: ProfileSource[];
  resources: (McpResource & { dashboard: boolean })[];
  signIn: ProfileSignIn;
  /** Tool counts, for a line like "12 tools: 7 read, 4 ask first". */
  counts: { tools: number; reads: number; writes: number; lookups: number; resources: number };
}

/** What `profileOf` knows besides the tools: the server's name and description, and its sign-in. */
export interface ProfileAbout {
  name?: string;
  description?: string | null;
  signIn?: Partial<ProfileSignIn>;
}

/** Splits `list_issues`, `getIssue`, `x-fetch.v2` into lowercase words. */
export function wordsOf(text: string): string[] {
  return text
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

const READ_VERBS = new Set([
  'get',
  'list',
  'search',
  'find',
  'query',
  'read',
  'fetch',
  'describe',
  'show',
  'count',
  'lookup',
  'view',
  'retrieve',
  'whoami',
  'browse',
  'explain',
  'inspect',
]);
const WRITE_VERBS = new Set([
  'create',
  'add',
  'update',
  'save',
  'set',
  'delete',
  'remove',
  'send',
  'post',
  'put',
  'patch',
  'transition',
  'move',
  'assign',
  'archive',
  'close',
  'merge',
  'publish',
  'upload',
  'write',
  'run',
  'execute',
  'reply',
  'react',
  'invite',
  'cancel',
  'trigger',
  'deploy',
  'approve',
  'comment',
  'edit',
  'insert',
  'drop',
  'schedule',
]);

/** The verb a tool's name starts with (after a service prefix like `jira_` or `slack_`). */
export function verbOf(name: string): string | null {
  for (const w of wordsOf(name)) {
    if (READ_VERBS.has(w) || WRITE_VERBS.has(w)) return w;
  }
  return null;
}

const singular = (w: string) =>
  w.endsWith('ies') ? `${w.slice(0, -3)}y` : w.endsWith('ses') ? w.slice(0, -2) : w.replace(/s$/, '');

/** The other words of a tool's name, singular: `list_issue_statuses` → issue, status. */
const nounsOf = (name: string): string[] => {
  const words = wordsOf(name);
  const verb = words.findIndex((w) => READ_VERBS.has(w) || WRITE_VERBS.has(w));
  return words.filter((_, i) => i !== verb).map(singular);
};

const propsOf = (t: McpTool): string[] =>
  Object.keys(((t.inputSchema as { properties?: object }).properties ?? {}) as object);
const requiredOf = (t: McpTool): string[] => {
  const r = (t.inputSchema as { required?: unknown }).required;
  return Array.isArray(r) ? r.filter((x): x is string => typeof x === 'string') : [];
};

const firstSentence = (text: string): string => {
  const t = text.trim().replace(/\s+/g, ' ');
  const m = /^(.{1,240}?[.!?])(\s|$)/.exec(t);
  return (m ? m[1]! : t.slice(0, 240)).trim();
};

const labelOf = (t: McpTool): string => {
  const title = t.title ?? t.annotations?.title;
  if (title) return title;
  const words = wordsOf(t.name);
  return words.length ? words.join(' ').replace(/^./, (c) => c.toUpperCase()) : t.name;
};

/** Reads, writes or lookups, from the server's marks first, then the name. */
function profileTool(t: McpTool): ProfileTool {
  const a = t.annotations ?? {};
  const destructive = a.destructiveHint === true;
  const marked = typeof a.readOnlyHint === 'boolean' || typeof a.destructiveHint === 'boolean';
  let kind: ProfileTool['kind'];
  if (a.readOnlyHint === true && !destructive) kind = 'read';
  else if (marked) kind = 'write';
  else {
    const verb = verbOf(t.name);
    kind = verb && READ_VERBS.has(verb) ? 'lookup' : 'write';
  }
  return {
    name: t.name,
    label: labelOf(t),
    description: t.description ? firstSentence(t.description) : '',
    kind,
    destructive,
    required: requiredOf(t),
  };
}

/** Words that point at a category, in tool names (worth 2) and descriptions (worth 1). */
const CATEGORY_WORDS: [CategoryId, RegExp][] = [
  [
    'tracker',
    /\b(issues?|tickets?|tasks?|sprints?|cycles?|epics?|backlogs?|jql|transitions?|bugs?|tracker|linear|jira)\b/,
  ],
  [
    'code_host',
    /\b(pull ?requests?|prs?|merge ?requests?|repos?|repositor(y|ies)|commits?|branch(es)?|forks?|pipelines?|gists?|github|gitlab|bitbucket)\b/,
  ],
  [
    'email',
    /\b(e-?mails?|mails?|inbox(es)?|audiences?|broadcasts?|recipients?|bounces?|smtp|newsletters?|resend)\b/,
  ],
  [
    'observability',
    /\b(logs?|incidents?|alerts?|metrics?|monitors?|traces?|spans?|uptime|errors?|exceptions?|on ?call)\b/,
  ],
  ['cms', /\b(cms|entries|entry|content ?types?|stories|publish(ed|ing)?|locales?|previews?)\b/],
  ['design', /\b(figma|frames?|nodes?|components?|designs?|layers?|prototypes?|styles?)\b/],
  ['docs', /\b(pages?|docs?|documents?|documentation|wiki|blocks?|articles?|notion|knowledge)\b/],
  ['database', /\b(sql|tables?|schemas?|columns?|rows?|databases?|postgres(ql)?|mysql|sqlite|indexes)\b/],
  ['messaging', /\b(channels?|messages?|threads?|reactions?|dms?|conversations?|slack|chats?)\b/],
];

const hits = (text: string, re: RegExp): number => {
  const g = new RegExp(re.source, 'g');
  return (text.match(g) ?? []).length;
};

/** The category its tools and resources point at, or null when they don't point clearly. */
export function categoryFromTools(
  tools: readonly McpTool[],
  resources: readonly McpResource[] = [],
): CategoryId | null {
  const score = new Map<CategoryId, number>();
  const add = (text: string, weight: number) => {
    for (const [id, re] of CATEGORY_WORDS) {
      const n = hits(text, re);
      if (n) score.set(id, (score.get(id) ?? 0) + n * weight);
    }
  };
  for (const t of tools) {
    add(wordsOf(t.name).join(' '), 2);
    if (t.title) add(t.title.toLowerCase(), 1);
    if (t.description) add(firstSentence(t.description).toLowerCase(), 1);
  }
  for (const r of resources) {
    add(`${r.name} ${r.title ?? ''}`.toLowerCase(), 2);
    if (r.description) add(firstSentence(r.description).toLowerCase(), 1);
  }
  const ranked = [...score].sort((a, b) => b[1] - a[1]);
  const [top, next] = ranked;
  if (!top || top[1] < 3) return null;
  // A clear lead only: a code host's issues mustn't make it a tracker.
  if (next && top[1] < next[1] * 1.3) return null;
  return top[0];
}

interface OperationRule {
  id: string;
  label: string;
  write: boolean;
  /** `verb`: the tool's verb. `nouns`: its nouns. `t`: the tool. */
  match: (x: { verb: string | null; nouns: string[]; t: McpTool; props: string[] }) => boolean;
}

const has = (nouns: string[], ...want: string[]) => nouns.some((n) => want.includes(n));
const READING = new Set(['get', 'read', 'fetch', 'retrieve', 'describe', 'show', 'view']);
const LISTING = new Set(['list', 'find', 'browse']);
const QUERY_PROP = /^(query|q|jql|search|filter|term|text)$/i;
const describesCreate = (t: McpTool) => /\bcreat(e|es|ing)\b/i.test(t.description);
const describesUpdate = (t: McpTool) => /\bupdat(e|es|ing)\b/i.test(t.description);

const ITEM = ['issue', 'ticket', 'task', 'item', 'story', 'bug'];
/** Operations people expect from each kind, matched against the tools the server lists. */
const OPERATIONS: Partial<Record<CategoryId, OperationRule[]>> = {
  tracker: [
    {
      id: 'list',
      label: 'List issues',
      write: false,
      match: ({ verb, nouns, t }) =>
        (verb !== null && LISTING.has(verb) && has(nouns, ...ITEM)) ||
        /my_?(issues|tickets|tasks)/i.test(t.name),
    },
    {
      id: 'search',
      label: 'Search issues',
      write: false,
      match: ({ verb, nouns, props }) =>
        (verb === 'search' ||
          verb === 'query' ||
          (verb === 'list' && props.some((p) => QUERY_PROP.test(p)))) &&
        (has(nouns, ...ITEM) || nouns.length === 0 || props.some((p) => /^jql$/i.test(p))),
    },
    {
      id: 'read',
      label: 'Read an issue’s details',
      write: false,
      match: ({ verb, nouns }) => verb !== null && READING.has(verb) && has(nouns, ...ITEM),
    },
    {
      id: 'create',
      label: 'Create issues',
      write: true,
      match: ({ verb, nouns, t }) =>
        has(nouns, ...ITEM) &&
        (verb === 'create' || verb === 'add' || (verb === 'save' && describesCreate(t))),
    },
    {
      id: 'status',
      label: 'Update an issue’s status',
      write: true,
      match: ({ verb, nouns, props, t }) =>
        verb === 'transition' ||
        ((verb === 'update' || verb === 'save' || verb === 'set' || verb === 'move') &&
          (has(nouns, 'status', 'state') ||
            (has(nouns, ...ITEM) &&
              (props.some((p) => /^(status|state)(_?id)?$|^transition/i.test(p)) || describesUpdate(t))))),
    },
    {
      id: 'comment',
      label: 'Comment on issues',
      write: true,
      match: ({ verb, nouns }) =>
        (verb === 'comment' || verb === 'add' || verb === 'create' || verb === 'save') &&
        has(nouns, 'comment'),
    },
    {
      id: 'projects',
      label: 'See projects',
      write: false,
      match: ({ verb, nouns }) =>
        verb !== null && (LISTING.has(verb) || READING.has(verb)) && has(nouns, 'project'),
    },
    {
      id: 'teams',
      label: 'See teams',
      write: false,
      match: ({ verb, nouns }) =>
        verb !== null && (LISTING.has(verb) || READING.has(verb)) && has(nouns, 'team'),
    },
  ],
  code_host: [
    {
      id: 'repos',
      label: 'Find repositories',
      write: false,
      match: ({ verb, nouns }) =>
        verb !== null &&
        (LISTING.has(verb) || verb === 'search') &&
        has(nouns, 'repository', 'repo', 'project'),
    },
    {
      id: 'prs',
      label: 'Read pull requests',
      write: false,
      match: ({ verb, nouns }) =>
        verb !== null &&
        READ_VERBS.has(verb) &&
        (has(nouns, 'pr', 'mr') || (has(nouns, 'pull', 'merge') && has(nouns, 'request'))),
    },
    {
      id: 'openPr',
      label: 'Open pull requests',
      write: true,
      // GitLab's server opens one with `save_merge_request`, which creates or updates.
      match: ({ verb, nouns, t }) =>
        (verb === 'create' || (verb === 'save' && describesCreate(t))) &&
        (has(nouns, 'pr', 'mr') || (has(nouns, 'pull', 'merge') && has(nouns, 'request'))),
    },
    {
      id: 'files',
      label: 'Read files',
      write: false,
      match: ({ verb, nouns }) => verb !== null && READ_VERBS.has(verb) && has(nouns, 'file', 'content'),
    },
    {
      id: 'issues',
      label: 'Work with issues',
      write: false,
      match: ({ verb, nouns }) => verb !== null && READ_VERBS.has(verb) && has(nouns, 'issue'),
    },
    {
      id: 'pipelines',
      label: 'See pipelines and checks',
      write: false,
      match: ({ verb, nouns }) =>
        verb !== null && READ_VERBS.has(verb) && has(nouns, 'pipeline', 'check', 'workflow', 'run', 'build'),
    },
  ],
  email: [
    {
      id: 'send',
      label: 'Send emails',
      write: true,
      match: ({ verb, nouns }) =>
        verb === 'send' && (has(nouns, 'email', 'mail', 'message', 'batch') || !nouns.length),
    },
    {
      id: 'emails',
      label: 'Read sent emails',
      write: false,
      match: ({ verb, nouns }) =>
        verb !== null && READ_VERBS.has(verb) && has(nouns, 'email', 'mail', 'message'),
    },
    {
      id: 'domains',
      label: 'See domains',
      write: false,
      match: ({ verb, nouns }) => verb !== null && READ_VERBS.has(verb) && has(nouns, 'domain'),
    },
    {
      id: 'audiences',
      label: 'See audiences and contacts',
      write: false,
      match: ({ verb, nouns }) =>
        verb !== null && READ_VERBS.has(verb) && has(nouns, 'audience', 'contact', 'list', 'segment'),
    },
    {
      id: 'broadcasts',
      label: 'Create broadcasts',
      write: true,
      match: ({ verb, nouns }) =>
        verb !== null && WRITE_VERBS.has(verb) && has(nouns, 'broadcast', 'campaign'),
    },
  ],
  database: [
    {
      id: 'query',
      label: 'Run queries',
      write: false,
      match: ({ verb, nouns, t }) =>
        verb === 'query' ||
        verb === 'execute' ||
        verb === 'run' ||
        has(nouns, 'sql') ||
        /\bsql\b/i.test(t.description),
    },
    {
      id: 'tables',
      label: 'List tables',
      write: false,
      match: ({ verb, nouns }) =>
        verb !== null && READ_VERBS.has(verb) && has(nouns, 'table', 'schema', 'database'),
    },
  ],
  docs: [
    {
      id: 'search',
      label: 'Search pages',
      write: false,
      match: ({ verb }) => verb === 'search' || verb === 'query',
    },
    {
      id: 'read',
      label: 'Read pages',
      write: false,
      match: ({ verb, nouns }) =>
        verb !== null &&
        READING.has(verb) &&
        (has(nouns, 'page', 'doc', 'document', 'block') || verb === 'fetch'),
    },
    {
      id: 'write',
      label: 'Create and edit pages',
      write: true,
      match: ({ verb, nouns }) =>
        verb !== null && WRITE_VERBS.has(verb) && has(nouns, 'page', 'doc', 'document', 'block', 'comment'),
    },
  ],
  messaging: [
    {
      id: 'channels',
      label: 'See channels',
      write: false,
      match: ({ verb, nouns }) =>
        verb !== null && READ_VERBS.has(verb) && has(nouns, 'channel', 'conversation'),
    },
    {
      id: 'history',
      label: 'Read messages',
      write: false,
      match: ({ verb, nouns }) =>
        verb !== null && READ_VERBS.has(verb) && has(nouns, 'message', 'history', 'thread', 'reply'),
    },
    {
      id: 'post',
      label: 'Post messages',
      write: true,
      match: ({ verb, nouns }) =>
        (verb === 'post' || verb === 'send' || verb === 'reply') &&
        (has(nouns, 'message', 'thread', 'reply') || !nouns.length),
    },
  ],
  observability: [
    {
      id: 'logs',
      label: 'Search logs',
      write: false,
      match: ({ verb, nouns }) => verb !== null && READ_VERBS.has(verb) && has(nouns, 'log'),
    },
    {
      id: 'incidents',
      label: 'See incidents and errors',
      write: false,
      match: ({ verb, nouns }) =>
        verb !== null &&
        READ_VERBS.has(verb) &&
        has(nouns, 'incident', 'error', 'issue', 'alert', 'exception'),
    },
  ],
};

/** Where data is organised, and the words for it. Read through a tool that lists it. */
const CONTAINERS: [string, string[]][] = [
  ['Workspaces', ['workspace', 'organization', 'org', 'site']],
  ['Teams', ['team']],
  ['Projects', ['project']],
  ['Repositories', ['repository', 'repo']],
  ['Channels', ['channel']],
  ['Domains', ['domain']],
  ['Audiences', ['audience']],
  ['Tables', ['table']],
];

/**
 * Whether a dashboard can read the tool on a timer: it only reads (marked, or a lookup that
 * asks first), and it lists or queries rather than reading one item it would need to be given.
 */
const dashboardReads = (p: ProfileTool, verb: string | null): boolean =>
  (p.kind === 'read' || p.kind === 'lookup') &&
  (p.required.length === 0 || verb === 'query' || verb === 'search' || verb === 'count');

/** A resource a dashboard can read: a fixed one (templates need values), JSON or text. */
const resourceReadable = (r: McpResource): boolean =>
  r.kind === 'resource' && (!r.mimeType || /json|text|csv|yaml|xml/i.test(r.mimeType));

/** A server's profile from its tools and resources. No call is made and no AI is used. */
export function profileOf(
  tools: readonly McpTool[],
  resources: readonly McpResource[] = [],
  about: ProfileAbout = {},
): McpProfile {
  const fromTools = categoryFromTools(tools, resources);
  const category = fromTools ?? guessCategory(`${about.name ?? ''} ${about.description ?? ''}`.trim());
  const categoryFrom = fromTools ? 'tools' : 'name';
  const profiled = tools.map((t) => ({ t, p: profileTool(t), verb: verbOf(t.name), nouns: nounsOf(t.name) }));
  const operations: ProfileOperation[] = [];
  for (const rule of OPERATIONS[category] ?? []) {
    const found = profiled
      .filter((x) => rule.match({ verb: x.verb, nouns: x.nouns, t: x.t, props: propsOf(x.t) }))
      .map((x) => x.p.name);
    if (found.length) operations.push({ id: rule.id, label: rule.label, tools: found, write: rule.write });
  }
  const containers: McpProfile['containers'] = [];
  for (const [label, words] of CONTAINERS) {
    const hit = profiled.find(
      (x) =>
        x.verb !== null &&
        (LISTING.has(x.verb) || x.verb === 'get' || x.verb === 'search') &&
        x.p.kind !== 'write' &&
        x.nouns.length > 0 &&
        words.includes(x.nouns[x.nouns.length - 1]!),
    );
    if (hit) containers.push({ label, tool: hit.p.name });
  }
  const res = resources.map((r) => ({ ...r, dashboard: resourceReadable(r) }));
  const dashboard: ProfileSource[] = [
    ...profiled
      .filter((x) => dashboardReads(x.p, x.verb))
      .map((x) => ({
        ref: x.p.name,
        label: x.p.label,
        kind: 'tool' as const,
        asksFirst: x.p.kind !== 'read',
      })),
    ...res
      .filter((r) => r.dashboard)
      .map((r) => ({ ref: r.uri, label: r.title ?? r.name, kind: 'resource' as const, asksFirst: false })),
  ];
  const all = profiled.map((x) => x.p);
  const reads = all.filter((p) => p.kind === 'read');
  const writes = all.filter((p) => p.kind === 'write');
  const lookups = all.filter((p) => p.kind === 'lookup');
  const signIn: ProfileSignIn = {
    kind: about.signIn?.kind ?? 'none',
    secrets: about.signIn?.secrets ?? [],
    scopes: about.signIn?.scopes ?? [],
  };
  return {
    category,
    categoryFrom,
    description: about.description?.trim() ? firstSentence(about.description) : null,
    reads,
    writes,
    lookups,
    operations,
    containers,
    dashboard,
    resources: res,
    signIn,
    counts: {
      tools: tools.length,
      reads: reads.length,
      writes: writes.length,
      lookups: lookups.length,
      resources: resources.length,
    },
  };
}

const list = (names: readonly string[], max = 12): string =>
  names.length > max ? `${names.slice(0, max).join(', ')} and ${names.length - max} more` : names.join(', ');

/**
 * What an agent is told about one server, from its profile: which tools only read, which change
 * things and ask first, and that it has nothing else. Tool names are as the agent sees them
 * (`mcp__<server>__<tool>`).
 */
export function profileInstructions(serverId: string, displayName: string, p: McpProfile): string {
  const q = (names: readonly string[]) => list(names.map((n) => `mcp__${serverId}__${n}`));
  const lines = [`${displayName} (${serverId}, ${categoryOf(p.category).label}):`];
  if (p.reads.length) lines.push(`- Only read: ${q(p.reads.map((t) => t.name))}.`);
  if (p.lookups.length)
    lines.push(
      `- Look things up but aren't marked read-only, so they ask first: ${q(p.lookups.map((t) => t.name))}.`,
    );
  if (p.writes.length) lines.push(`- Change things and ask first: ${q(p.writes.map((t) => t.name))}.`);
  if (p.resources.length)
    lines.push(
      `- Resources: ${list(
        p.resources.map((r) => r.uri),
        8,
      )}.`,
    );
  if (!p.counts.tools && !p.resources.length) lines.push('- No tools or resources.');
  return lines.join('\n');
}

/** The tools of a server as a list for people: "12 tools: 7 read, 4 ask first". */
export const profileCountText = (p: McpProfile): string => {
  const ask = p.counts.writes + p.counts.lookups;
  const parts = [`${p.counts.tools} ${p.counts.tools === 1 ? 'tool' : 'tools'}`];
  if (p.counts.tools) parts.push(`${p.counts.reads} only read, ${ask} ask first`);
  return parts.join(': ');
};
