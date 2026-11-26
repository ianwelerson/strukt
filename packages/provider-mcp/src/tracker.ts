import {
  KEY_PATTERN,
  keyPrefix,
  normalizeStatus,
  type ItemRef,
  type NewTrackerItem,
  type PriorityLevel,
  type TrackerCapability,
  type TrackerUser,
  type TrackerComment,
  type TrackerPriority,
  type TrackerProvider,
  type TrackerStatus,
  type WorkItem,
  type WorkItemDetail,
} from '@strukt/providers';
import { StruktError, isPlainObject } from '@strukt/shared';
import type { McpToolResult } from './connect';
import { renderArgs, type Mapping } from './mapping';

type Obj = Record<string, unknown>;

/** A tool result as data: its structured result, its text as JSON, or the text. */
export function resultData(r: McpToolResult): unknown {
  if (r.structured !== undefined) return r.structured;
  try {
    return JSON.parse(r.text);
  } catch {
    return r.text;
  }
}

const LIST_KEYS = [
  'issues',
  'items',
  'results',
  'data',
  'nodes',
  'tickets',
  'tasks',
  'values',
  'transitions',
  'statuses',
];

/** The list of objects in a result: the result itself, or its first list of objects. */
export function listIn(data: unknown, depth = 0): Obj[] {
  if (Array.isArray(data)) return data.filter(isPlainObject);
  if (!isPlainObject(data) || depth > 3) return [];
  for (const k of LIST_KEYS) if (Array.isArray(data[k])) return listIn(data[k], depth + 1);
  for (const v of Object.values(data)) {
    if (Array.isArray(v) && v.some(isPlainObject)) return v.filter(isPlainObject);
    if (isPlainObject(v)) {
      const inner = listIn(v, depth + 1);
      if (inner.length) return inner;
    }
  }
  return [];
}

function at(o: unknown, path: string): unknown {
  return path.split('.').reduce<unknown>((x, k) => (isPlainObject(x) ? x[k] : undefined), o);
}
function first(o: unknown, paths: readonly string[]): unknown {
  for (const p of paths) {
    const v = at(o, p);
    if (v !== undefined && v !== null && v !== '') return v;
  }
  return undefined;
}
const str = (v: unknown): string | undefined =>
  typeof v === 'string' ? v : typeof v === 'number' ? String(v) : undefined;

const P = {
  key: ['key', 'identifier', 'issueKey', 'issue_key', 'number', 'id'],
  title: ['title', 'summary', 'fields.summary', 'name'],
  status: ['status.name', 'fields.status.name', 'state.name', 'status', 'state'],
  statusType: [
    'status.statusCategory.key',
    'fields.status.statusCategory.key',
    'state.type',
    'status.type',
    'status.category',
    'statusType',
  ],
  url: ['url', 'html_url', 'web_url', 'webUrl', 'browseUrl', 'link'],
  updated: ['updatedAt', 'updated', 'fields.updated', 'updated_at'],
  labels: ['labels', 'fields.labels'],
  description: ['description', 'fields.description', 'body'],
  comments: ['comments', 'fields.comment.comments'],
  priority: ['priority', 'fields.priority', 'priorityLabel'],
  assigneeName: [
    'assignee.displayName',
    'assignee.name',
    'fields.assignee.displayName',
    'assignee.email',
    'assignee',
  ],
  assigneeId: ['assignee.id', 'assignee.accountId', 'fields.assignee.accountId', 'assigneeId'],
} as const;

/** The number a level goes as to a tool that takes one: Linear's scale, 1 urgent to 4 low. */
const PRIORITY_NUMBER: Record<PriorityLevel, number> = { urgent: 1, high: 2, medium: 3, low: 4 };

/** Priority names trackers use, by the level Strukt sorts with. Anything else is no priority. */
const PRIORITY_NAMES: Record<string, TrackerPriority['level']> = {
  urgent: 'urgent',
  highest: 'urgent',
  blocker: 'urgent',
  critical: 'urgent',
  p0: 'urgent',
  high: 'high',
  major: 'high',
  p1: 'high',
  medium: 'medium',
  normal: 'medium',
  p2: 'medium',
  low: 'low',
  lowest: 'low',
  minor: 'low',
  trivial: 'low',
  p3: 'low',
  p4: 'low',
};
/** Linear-style numbers: 1 is urgent, 4 low, 0 none. */
const PRIORITY_NUMBERS: Record<number, TrackerPriority['level']> = {
  1: 'urgent',
  2: 'high',
  3: 'medium',
  4: 'low',
};
const LEVEL_NAMES = { urgent: 'Urgent', high: 'High', medium: 'Medium', low: 'Low' } as const;

/**
 * An item's priority as a tracker server shapes it: a name ("High", "P1", a tracker's
 * `{ name: "Highest" }`), a Linear-style number, or `{ value, name }`. A name Strukt doesn't
 * know is no priority rather than a guess.
 */
export function priorityFrom(v: unknown): TrackerPriority | undefined {
  if (typeof v === 'number') {
    const level = PRIORITY_NUMBERS[v];
    return level ? { level, name: LEVEL_NAMES[level] } : undefined;
  }
  if (typeof v === 'string') {
    const name = v.trim();
    const level = PRIORITY_NAMES[name.toLowerCase()];
    return level ? { level, name } : undefined;
  }
  if (isPlainObject(v)) {
    const name = str(first(v, ['name', 'label', 'displayName']));
    const byName = name ? priorityFrom(name) : undefined;
    if (byName) return byName;
    const n = first(v, ['value', 'priority']);
    const byNumber = typeof n === 'number' ? priorityFrom(n) : undefined;
    return byNumber && name?.trim() ? { ...byNumber, name: name.trim() } : byNumber;
  }
  return undefined;
}

/** The item's link: its own, or the browse page next to a REST `self` link. */
function urlOf(o: Obj, key: string): string {
  const own = str(first(o, P.url));
  if (own) return own;
  const self = str(o.self);
  const m = self?.match(/^(https?:\/\/[^/]+)\/rest\//);
  return m ? `${m[1]}/browse/${key}` : '';
}

function textOf(v: unknown): string {
  if (typeof v === 'string') return v;
  if (isPlainObject(v) || Array.isArray(v)) {
    // Rich text documents (paragraphs of text nodes): keep their words.
    const parts: string[] = [];
    const walk = (x: unknown) => {
      if (isPlainObject(x)) {
        if (typeof x.text === 'string') parts.push(x.text);
        Object.values(x).forEach(walk);
      } else if (Array.isArray(x)) x.forEach(walk);
    };
    walk(v);
    return parts.join(' ');
  }
  return '';
}

export interface McpTrackerOptions {
  /** The provider id: `mcp-<server id>`. */
  id: string;
  displayName: string;
  mapping: Mapping;
  /** Calls one of the server's tools. */
  call: (tool: string, args: Record<string, unknown>) => Promise<McpToolResult>;
}

/**
 * A tracker backed by an MCP server, through your confirmed mapping. It reads results the way
 * most trackers shape them (key, title or summary, status, link), so its items sit in Work next
 * to built-in trackers'.
 */
export function createMcpTracker(o: McpTrackerOptions): TrackerProvider {
  const actions = o.mapping.actions;
  const capabilities = new Set<TrackerCapability>();
  if (actions.comment) capabilities.add('comment');
  if (actions.setStatus && actions.statuses) capabilities.add('setStatus');
  if (actions.createItem) capabilities.add('createItem');
  if (actions.setTitle) capabilities.add('setTitle');
  if (actions.setPriority) capabilities.add('setPriority');
  if (actions.setAssignee && actions.users) capabilities.add('setAssignee');
  /** A key seen per container, to list statuses where a tracker lists them per item. */
  const sampleKey = new Map<string, string>();
  /**
   * Who Strukt is signed in as, by the tracker's id: the one assignee of the items assigned to
   * you. Servers whose user list marks no one as you (Linear's) still get "me" this way.
   */
  let meId: string | undefined;

  /** The statuses as the tracker lists them: each one's name, and the id its move takes. */
  async function listStatuses(values: { key: string; container: string }) {
    const data = await run('statuses', values);
    return listIn(data)
      .map((s) => {
        const raw = str(first(s, ['id', 'transition_id', 'value']));
        const name = str(first(s, ['to.name', 'name', 'label']));
        if (!raw || !name) return null;
        const type = str(first(s, ['to.statusCategory.key', 'statusCategory.key', 'type', 'category']));
        return { raw, status: { id: name, name, type: normalizeStatus({ type: type ?? null, name }) } };
      })
      .filter((s): s is { raw: string; status: TrackerStatus } => s !== null);
  }

  const NOT_FOUND =
    /not found|does(n[’']t| not) exist|no such|could(n[’']t| not) find|unknown (issue|item|user)/i;
  const REFUSED = /permission|forbidden|not allowed|unauthori[sz]ed|access denied/i;

  async function run(action: string, values: Record<string, string>): Promise<unknown> {
    const a = actions[action];
    if (!a) throw new StruktError('UNAVAILABLE', `${o.displayName} has no tool mapped for this.`);
    return resultData(await o.call(a.tool, renderArgs(a.args, values)));
  }

  /**
   * Runs a field change. A number placeholder goes as a number, and an argument that is only
   * `{{assignee}}` goes as null to clear it: update tools take those, not text.
   */
  async function change(action: string, values: Record<string, string>, nulls: string[] = []) {
    const a = actions[action];
    if (!a) throw new StruktError('UNAVAILABLE', `${o.displayName} has no tool mapped for this.`);
    const args: Record<string, unknown> = renderArgs(a.args, values);
    for (const [k, template] of Object.entries(a.args)) {
      if (template === '{{priorityNumber}}') args[k] = Number(values.priorityNumber);
      if (nulls.some((n) => template === `{{${n}}}`)) args[k] = null;
    }
    try {
      await o.call(a.tool, args);
    } catch (error) {
      // The tool's own refusal, in words the card can show: who or what is unknown, or no right.
      const text = error instanceof Error ? error.message : String(error);
      if (REFUSED.test(text))
        throw new StruktError('UNAUTHORIZED', `${text.replace(/\.$/, '')}. Nothing was changed.`, {
          cause: error,
        });
      if (NOT_FOUND.test(text) || (/user|assignee/i.test(action) && /invalid|unknown/i.test(text)))
        throw new StruktError('NOT_FOUND', `${text.replace(/\.$/, '')}. Nothing was changed.`, {
          cause: error,
        });
      throw error;
    }
  }

  function toItem(raw: Obj): WorkItem | null {
    const key = str(first(raw, P.key));
    const title = str(first(raw, P.title));
    if (!key || !title) return null;
    const statusName = str(first(raw, P.status)) ?? 'Open';
    const type = str(first(raw, P.statusType));
    const labels = first(raw, P.labels);
    const updated = str(first(raw, P.updated));
    const priority = priorityFrom(first(raw, P.priority));
    const container = KEY_PATTERN.test(key) ? keyPrefix(key) : undefined;
    if (container && !sampleKey.has(container)) sampleKey.set(container, key);
    return {
      ref: { provider: o.id, key, url: urlOf(raw, key), title },
      title,
      // A status is known by its name: items often carry only the name, and a tracker that moves
      // by transition has ids that never show on the item. Moves look the real id up.
      status: {
        id: statusName,
        name: statusName,
        type: normalizeStatus({ type: type ?? null, name: statusName }),
      },
      ...(priority ? { priority } : {}),
      blockedBy: [] as ItemRef[],
      labels: Array.isArray(labels) ? labels.filter((l): l is string => typeof l === 'string') : [],
      ...(container ? { container } : {}),
      updatedAt: updated && !Number.isNaN(Date.parse(updated)) ? new Date(updated) : new Date(0),
    };
  }

  const tracker: TrackerProvider = {
    id: o.id,
    displayName: o.displayName,
    capabilities,
    async whoami() {
      return { name: o.displayName };
    },
    async listAssigned() {
      const raws = listIn(await run('listAssigned', {}));
      const ids = new Set(raws.map((r) => str(first(r, P.assigneeId))).filter(Boolean));
      if (ids.size === 1) meId = [...ids][0];
      return raws.map(toItem).filter((i): i is WorkItem => i !== null);
    },
    async getItem(key) {
      let data: unknown;
      try {
        data = await run('getItem', { key });
      } catch (error) {
        // The tool's own "not found" is the tracker saying there is no such item.
        if (error instanceof Error && NOT_FOUND.test(error.message))
          throw new StruktError('NOT_FOUND', `${o.displayName} has no item ${key}.`, { cause: error });
        throw error;
      }
      const raw = isPlainObject(data) ? (isPlainObject(data.issue) ? data.issue : data) : null;
      const item = raw ? toItem(raw) : null;
      if (!raw || !item) throw new StruktError('NOT_FOUND', `${o.displayName} has no item ${key}.`);
      const toComment = (c: Obj, n: number): TrackerComment => ({
        id: str(c.id) ?? String(n + 1),
        author: str(first(c, ['author.displayName', 'author.name', 'author', 'user'])) ?? '',
        body: textOf(first(c, ['body', 'text', 'content'])),
        createdAt: new Date(str(first(c, ['created', 'createdAt', 'created_at'])) ?? 0),
      });
      const listed = first(raw, P.comments);
      // The item's own comments, else its comments tool's (Linear's get_issue leaves them out).
      const comments: TrackerComment[] = Array.isArray(listed)
        ? listed.filter(isPlainObject).map(toComment)
        : actions.comments
          ? listIn(await run('comments', { key })).map(toComment)
          : [];
      // An assignee only when the item says (a name, or an object with one); null when empty.
      const assigneeName = str(first(raw, P.assigneeName));
      const assignee: TrackerUser | null | undefined = assigneeName
        ? { id: str(first(raw, P.assigneeId)) ?? assigneeName, name: assigneeName }
        : 'assignee' in raw
          ? null
          : undefined;
      const detail: WorkItemDetail = {
        ...item,
        description: textOf(first(raw, P.description)),
        comments,
        children: [],
        ...(assignee !== undefined ? { assignee } : {}),
      };
      return detail;
    },
    async statuses(container) {
      if (!actions.statuses) return [];
      const key = (container && sampleKey.get(container)) ?? [...sampleKey.values()][0] ?? '';
      const at = container ?? (key && KEY_PATTERN.test(key) ? keyPrefix(key) : '');
      // Two transitions to the same status are one status.
      const seen = new Set<string>();
      return (await listStatuses({ key, container: at }))
        .map((s) => s.status)
        .filter((s) => !seen.has(s.id) && Boolean(seen.add(s.id)));
    },
    async setStatus(key, statusId) {
      // A status's id is its name: the move takes the id the tracker lists it with for this
      // item (a transition id, a state id), or the value as given when nothing matches.
      let target = statusId;
      if (actions.statuses) {
        const container = KEY_PATTERN.test(key) ? keyPrefix(key) : '';
        const listed = await listStatuses({ key, container }).catch(() => []);
        const hit =
          listed.find((s) => s.status.id === statusId) ??
          listed.find((s) => s.status.name.toLowerCase() === statusId.toLowerCase());
        if (hit) target = hit.raw;
      }
      await run('setStatus', { key, statusId: target });
    },
    async comment(key, markdown) {
      await run('comment', { key, body: markdown });
    },
    ...(actions.deleteComment
      ? {
          async deleteComment(key: string, commentId: string) {
            await change('deleteComment', { key, commentId });
          },
        }
      : {}),
    ...(actions.setTitle
      ? {
          async setTitle(key: string, title: string) {
            await change('setTitle', { key, title });
          },
        }
      : {}),
    ...(actions.setPriority
      ? {
          async setPriority(key: string, priority: PriorityLevel | null) {
            await change('setPriority', {
              key,
              priority: priority ?? 'none',
              priorityNumber: String(priority ? PRIORITY_NUMBER[priority] : 0),
            });
          },
        }
      : {}),
    ...(actions.setAssignee && actions.users
      ? {
          async assignees(container?: string): Promise<TrackerUser[]> {
            const seen = new Set<string>();
            return listIn(await run('users', { container: container ?? '' }))
              .map((u): TrackerUser | null => {
                const name = str(first(u, ['displayName', 'name', 'email']));
                const email = str(first(u, ['email', 'emailAddress']));
                const id = str(first(u, ['id', 'accountId', 'email', 'name']));
                if (!id || !name || seen.has(id) || u.active === false || u.isActive === false) return null;
                seen.add(id);
                const me = u.isMe === true || u.me === true || (meId !== undefined && id === meId);
                // A full name next to a handle: either one finds them.
                const aliases = [str(u.name), str(u.displayName)].filter(
                  (a): a is string => Boolean(a) && a !== name,
                );
                return {
                  id,
                  name,
                  ...(email ? { email } : {}),
                  ...(aliases.length ? { aliases } : {}),
                  ...(me ? { me } : {}),
                };
              })
              .filter((u): u is TrackerUser => u !== null);
          },
          async setAssignee(key: string, userId: string | null) {
            await change('setAssignee', { key, assignee: userId ?? '' }, userId === null ? ['assignee'] : []);
          },
        }
      : {}),
    ...(actions.containers
      ? {
          async containers() {
            return listIn(await run('containers', {}))
              .map((c) => {
                const id = str(first(c, ['id', 'key', 'name']));
                const name = str(first(c, ['name', 'displayName', 'key'])) ?? id;
                const key = str(first(c, ['key', 'identifier']));
                return id && name ? { id, name, ...(key ? { key } : {}), labels: [] as string[] } : null;
              })
              .filter((c): c is NonNullable<typeof c> => c !== null);
          },
        }
      : {}),
    ...(actions.createItem
      ? {
          async createItem(item: NewTrackerItem): Promise<ItemRef> {
            const a = actions.createItem!;
            // Arguments left empty (no team picked) aren't sent: the tool uses its default.
            const args = Object.fromEntries(
              Object.entries(
                renderArgs(a.args, {
                  title: item.title,
                  description: item.description,
                  container: item.container ?? '',
                }),
              ).filter(([, v]) => v !== ''),
            );
            const data = resultData(await o.call(a.tool, args));
            const raw = isPlainObject(data) ? (isPlainObject(data.issue) ? data.issue : data) : null;
            const key = raw ? str(first(raw, P.key)) : undefined;
            if (!raw || !key)
              throw new StruktError('UNAVAILABLE', `${o.displayName} didn't say which item it created.`);
            return {
              provider: o.id,
              key,
              url: urlOf(raw, key),
              title: str(first(raw, P.title)) ?? item.title,
            };
          },
        }
      : {}),
    parseKey(text) {
      const m = text.match(KEY_PATTERN);
      return m ? m[1]! : null;
    },
  };
  return tracker;
}

/** The provider id a server's mapped tracker gets. */
export const trackerIdFor = (serverId: string) => `mcp-${serverId}`;
