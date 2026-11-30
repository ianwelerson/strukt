import {
  and,
  eq,
  inArray,
  ne,
  queueItems,
  spaces,
  workItems,
  workSources,
  type Database,
  type Json,
  type QueueItem as QueueRow,
  type Space,
  type WorkItemRow,
  type WorkSource,
  type WorkStatus,
} from '@strukt/db';
import {
  fieldEditsOf,
  keyPrefix,
  offlineError,
  PRIORITY_LEVELS,
  type FieldEdit,
  type PriorityLevel,
  type ProviderRegistry,
  type TrackerProvider,
  type TrackerUser,
  type StatusType,
  type TrackerStatus,
  type WorkItem,
  type WorkItemDetail,
} from '@strukt/providers';
import { isStruktError, StruktError } from '@strukt/shared';
import { z } from 'zod';
import type { IntegrationsService } from './integrations';
import type { ProjectsService, ProjectSummary } from './projects';
import { guessSize } from './queue/estimate';
import { readiness, type QueueItem as LogicItem, type WorkRef } from './queue/queue';
import type { SettingsService } from './settings';
import type { OutboxItem, OutboxService } from './travel/outbox';

export const WORK_COLUMNS = ['todo', 'next', 'progress', 'review', 'done'] as const;
export type WorkColumn = (typeof WORK_COLUMNS)[number];

/** Tracker polling interval. Refresh runs at once, whatever the interval. */
export const WORK_POLL_MS = 5 * 60_000;
/** Done shows the last week. */
const DONE_WINDOW_MS = 7 * 86_400_000;

export const BoardInput = z
  .object({
    /** A tracker id, or 'none' for briefs and spaces without a ticket. */
    provider: z.string().min(1).max(64).optional(),
    projectId: z.string().min(1).optional(),
    query: z.string().max(200).optional(),
  })
  .default({});

export const WorkItemIdInput = z.object({ workItemId: z.string().min(1).max(200) }).strict();
export const MoveStatusInput = z
  .object({ workItemId: z.string().min(1).max(200), statusId: z.string().min(1).max(200) })
  .strict();
export const SetPriorityInput = z
  .object({
    workItemId: z.string().min(1).max(200),
    /** A level, or `none` to clear it. */
    priority: z.enum([...PRIORITY_LEVELS, 'none']),
  })
  .strict();
export const SetTitleInput = z
  .object({
    workItemId: z.string().min(1).max(200),
    title: z.string().trim().min(1, 'Give the item a title.').max(250),
  })
  .strict();
export const SetAssigneeInput = z
  .object({
    workItemId: z.string().min(1).max(200),
    /** Someone from `assignees`: their id, email or name, or `me`. Null leaves it with no one. */
    assignee: z.string().trim().min(1).max(200).nullable(),
  })
  .strict();
export const RefreshInput = z.object({ provider: z.string().min(1).max(64).optional() }).default({});
export const SetItemProjectInput = z
  .object({ workItemId: z.string().min(1).max(200), projectId: z.string().min(1) })
  .strict();

/**
 * Where a tracker item lives: its link up to its key (`https://linear.app/acme/issue`), so the
 * same key in two workspaces or two sites is two items. Empty when the link doesn't name the key.
 */
function placeOf(i: { key: string; url: string }): string {
  const at = i.url.toUpperCase().indexOf(`/${i.key.toUpperCase()}`);
  return at > 0 ? i.url.slice(0, at).toLowerCase() : '';
}

/**
 * The same item listed twice (Linear through its API and its MCP server): the same key in the
 * same place, or the same key from a tracker that gives no link to tell them apart.
 */
export function sameItem(a: { key: string; url: string }, b: { key: string; url: string }): boolean {
  if (a.key.toUpperCase() !== b.key.toUpperCase()) return false;
  const pa = placeOf(a);
  const pb = placeOf(b);
  return pa === pb || !pa || !pb;
}

export interface StatusSuggestion {
  statusId: string;
  name: string;
  type: StatusType;
  /** Why: "Its PR is open for review". */
  reason: string;
}

export interface Waiting {
  ref: string;
  label: string;
  when: 'ready_for_review' | 'handed_off' | 'merged';
}

/** One card on the Work board. */
export interface WorkCard {
  id: string;
  column: WorkColumn;
  title: string;
  /** The tracker, or null for a brief or a space without a ticket. */
  provider: string | null;
  key: string | null;
  url: string | null;
  projectId: string | null;
  /** The tracker's status name, "Brief", or the space's state. */
  status: string;
  statusType: StatusType | null;
  /** The tracker's priority, or null when it has none (briefs, spaces without a ticket). */
  priority: { level: 'urgent' | 'high' | 'medium' | 'low'; name: string } | null;
  estimate: number | null;
  labels: string[];
  workItemId: string | null;
  queueItemId: string | null;
  /** The scheduled or triggered brief that added it to the queue (D34.3), or null. */
  triggerId: string | null;
  spaceId: string | null;
  spaceStatus: Space['status'] | null;
  /** 0-based position in the queue. */
  position: number | null;
  waitingOn: Waiting[];
  /** The tracker's "blocked by", offered as dependencies. */
  blockedBy: { key: string; title: string | null }[];
  runMode: 'normal' | 'fast' | null;
  startOption: 'start' | 'set_up_and_wait' | null;
  /** Its status went back after the work was done: start another iteration. */
  cameBack: boolean;
  iteration: number | null;
  suggestion: StatusSuggestion | null;
  /** The fields its tracker can change from Strukt (each after you confirm it). */
  edits: FieldEdit[];
  updatedAt: number;
}

export interface SourceView {
  provider: string;
  displayName: string;
  syncedAt: number | null;
  attemptedAt: number | null;
  error: string | null;
  count: number;
  /**
   * Another tracker lists the same items (Linear through its API and through its MCP server):
   * Work shows them once, from that one.
   */
  sameAs: string | null;
  /**
   * The teams (key prefixes, like ENG for ENG-12) its items come from, so a project can pick
   * the ones that belong to it.
   */
  teams: string[];
}

/** A tracker MCP server as Work needs to know it: mapped or not, signed in or not. */
export interface TrackerServerState {
  id: string;
  name: string;
  /** Connected as a tracker, but no usable mapping yet. */
  needsMapping: boolean;
  /** Its sign-in ran out or was turned down. */
  signedOut: boolean;
}

/** Why Work shows no tracker items (or why some are missing), and what to do about it. */
export interface WorkNotice {
  reason: 'no_tracker' | 'not_mapped' | 'signed_out' | 'syncing' | 'none_assigned';
  text: string;
  action: {
    label: string;
    kind: 'connect' | 'map' | 'sign_in' | 'refresh';
    /** The MCP server to map, for `map`. */
    serverId?: string;
  } | null;
}

export interface Board {
  cards: WorkCard[];
  sources: SourceView[];
  /** Cards per provider ('none' for no ticket) before the provider filter. */
  counts: Record<string, number>;
  slots: { mode: 'auto' | 'fixed'; limit: number; used: number };
  paused: boolean;
  /** Why there are no tracker items, or what keeps some out. Null when all is well. */
  notice: WorkNotice | null;
}

export interface WorkDeps {
  providers: ProviderRegistry;
  integrations: IntegrationsService;
  projects: ProjectsService;
  settings: SettingsService;
  /** Sends a message to a space's AI: how a new iteration starts. */
  send?: (spaceId: string, text: string) => Promise<unknown>;
  /**
   * Starts a space's next iteration (the PRs service): moves a space whose PR merged onto a new
   * branch and sends its workflow back to building.
   */
  newIteration?: (spaceId: string, extra: Record<string, Json>) => Promise<Space>;
  /** Offline, a status move waits in the Outbox for your Send (D16.3). */
  outbox?: OutboxService;
  offline?: () => boolean;
  now?: () => number;
  /** Tracker MCP servers, so Work can say when one waits for a mapping or a sign-in. */
  trackerServers?: () => TrackerServerState[];
}

const RANK: Record<StatusType, number> = { backlog: 0, todo: 1, started: 2, review: 3, done: 4, canceled: 5 };
const SPACE_LABEL: Record<Space['status'], string> = {
  new: 'Setting up',
  setting_up: 'Setting up',
  ready: 'Your turn',
  blocked: 'Setup failed',
  working: 'Working',
  waiting: 'Needs you',
  paused: 'Paused',
  in_review: 'In review',
  done: 'Done',
  archived: 'Archived',
};

export const workItemId = (provider: string, key: string) => `${provider}:${key}`;

/** Which project an item belongs to: a key prefix, then matching words, then the only project. */
export function routeItem(
  item: { provider: string; key: string; title: string },
  projects: readonly Pick<ProjectSummary, 'id' | 'trackers'>[],
): string | null {
  const prefix = keyPrefix(item.key);
  const linked = projects.filter((p) => p.trackers.some((t) => t.integrationId === item.provider));
  const pool = linked.length ? linked : projects;
  const byPrefix = pool.filter((p) =>
    p.trackers.some((t) => t.keyPrefixes.map((k) => k.toUpperCase()).includes(prefix)),
  );
  if (byPrefix.length === 1) return byPrefix[0]!.id;
  const title = item.title.toLowerCase();
  const byWords = (byPrefix.length ? byPrefix : pool)
    .map((p) => ({
      id: p.id,
      hits: p.trackers.flatMap((t) => t.matchWords).filter((w) => w && title.includes(w.toLowerCase()))
        .length,
    }))
    .filter((p) => p.hits > 0)
    .sort((a, b) => b.hits - a.hits);
  if (byWords.length && (byWords.length === 1 || byWords[0]!.hits > byWords[1]!.hits)) return byWords[0]!.id;
  if (byPrefix.length) return byPrefix[0]!.id;
  return pool.length === 1 ? pool[0]!.id : null;
}

/**
 * The status a tracker item should move to, given its space. It only moves forward, leaves items that
 * are done or in QA alone, and skips blocked or paused work. Each move waits for your yes.
 */
export function suggestStatus(
  item: Pick<WorkItemRow, 'statusType' | 'statusName' | 'statusId'>,
  space: Pick<Space, 'status'> | null,
  statuses: readonly WorkStatus[],
  statusMap: Readonly<Record<string, string>> = {},
): StatusSuggestion | null {
  if (!space) return null;
  if (item.statusType === 'done' || item.statusType === 'canceled') return null;
  if (item.statusType === 'review' && /\bqa\b/i.test(item.statusName)) return null;
  const want: { type: StatusType; mapKey: string; reason: string } | null =
    space.status === 'in_review'
      ? { type: 'review', mapKey: 'review', reason: 'Its PR is open for review' }
      : space.status === 'done'
        ? { type: 'done', mapKey: 'merged', reason: 'The work is merged' }
        : space.status === 'working' || space.status === 'waiting' || space.status === 'setting_up'
          ? { type: 'started', mapKey: 'started', reason: 'A space is working on it' }
          : null;
  if (!want || RANK[want.type] <= RANK[item.statusType]) return null;
  const mapped = statusMap[want.mapKey];
  const target =
    (mapped
      ? statuses.find((s) => s.id === mapped || s.name.toLowerCase() === mapped.toLowerCase())
      : undefined) ?? statuses.find((s) => s.type === want.type);
  if (!target || target.id === item.statusId) return null;
  return { statusId: target.id, name: target.name, type: target.type, reason: want.reason };
}

export function createWork(database: Database, deps: WorkDeps) {
  const { db } = database;
  const now = deps.now ?? Date.now;
  let syncing: Promise<SyncResult[]> | null = null;
  const offline = () => deps.offline?.() === true;

  const source = (provider: string): WorkSource | undefined =>
    db.select().from(workSources).where(eq(workSources.provider, provider)).get();

  function saveSource(provider: string, values: Partial<WorkSource>): void {
    db.insert(workSources)
      .values({ provider, ...values })
      .onConflictDoUpdate({ target: workSources.provider, set: values })
      .run();
  }

  function spaceForKey(key: string, all: readonly Space[]): Space | undefined {
    return all
      .filter((s) => s.ticket?.key?.toUpperCase() === key.toUpperCase())
      .sort((a, b) => b.createdAt - a.createdAt)[0];
  }

  /** Writes one tracker's list into the cache: new and changed items, and drops the rest. */
  function store(provider: string, items: readonly WorkItem[], statuses: Record<string, WorkStatus[]>): void {
    const at = now();
    const projects = deps.projects.list();
    const allSpaces = db.select().from(spaces).all();
    // The first sync of a tracker lists what was already yours: only later ones are news.
    const seenBefore = Boolean(source(provider)?.syncedAt);
    database.transaction(() => {
      const before = new Map(
        db
          .select()
          .from(workItems)
          .where(eq(workItems.provider, provider))
          .all()
          .map((r) => [r.id, r]),
      );
      for (const item of items) {
        const id = workItemId(provider, item.ref.key);
        const prev = before.get(id);
        before.delete(id);
        const spaceId = prev?.spaceId ?? spaceForKey(item.ref.key, allSpaces)?.id ?? null;
        const wasFinished = prev && (prev.statusType === 'review' || prev.statusType === 'done');
        const isOpen = ['backlog', 'todo', 'started'].includes(item.status.type);
        const cameBackAt =
          spaceId && wasFinished && isOpen
            ? (prev.cameBackAt ?? at)
            : isOpen && prev?.cameBackAt
              ? prev.cameBackAt
              : null;
        const values = {
          provider,
          key: item.ref.key,
          url: item.ref.url,
          title: item.title,
          statusId: item.status.id,
          statusName: item.status.name,
          statusType: item.status.type,
          estimate: item.estimate ?? null,
          priority: item.priority ?? null,
          parent: item.parent ?? null,
          blockedBy: item.blockedBy,
          labels: item.labels,
          container: item.container ?? null,
          projectId:
            prev?.projectId ?? routeItem({ provider, key: item.ref.key, title: item.title }, projects),
          spaceId,
          assigned: true,
          itemUpdatedAt: item.updatedAt.getTime(),
          cameBackAt,
          updatedAt: at,
        };
        db.insert(workItems)
          .values({ id, ...values })
          .onConflictDoUpdate({ target: workItems.id, set: values })
          .run();
        // Newly yours (D34.3): a triggered brief can wait for it.
        if ((prev && !prev.assigned) || (!prev && seenBefore)) {
          database.events.append({
            type: 'work.item_assigned',
            subjectType: 'work_item',
            subjectId: id,
            data: {
              key: item.ref.key,
              title: item.title,
              url: item.ref.url ?? null,
              projectId: values.projectId,
            },
          });
        }
        if (cameBackAt && !prev?.cameBackAt) {
          database.events.append({
            type: 'work.came_back',
            subjectType: 'work_item',
            subjectId: id,
            data: { status: item.status.name, spaceId },
          });
        }
      }
      // Not listed any more (reassigned, or finished long ago): kept, but off the board.
      const gone = [...before.keys()];
      if (gone.length)
        db.update(workItems).set({ assigned: false, updatedAt: at }).where(inArray(workItems.id, gone)).run();
      saveSource(provider, { syncedAt: at, attemptedAt: at, error: null, count: items.length, statuses });
    });
  }

  interface SyncResult {
    provider: string;
    ok: boolean;
    count?: number;
    error?: string;
  }

  async function syncOne(provider: string, fresh: boolean): Promise<SyncResult> {
    const tracker = deps.providers.get('tracker', provider);
    try {
      const items = await tracker.listAssigned();
      const statuses: Record<string, WorkStatus[]> = { ...(source(provider)?.statuses ?? {}) };
      const containers = [...new Set(items.map((i) => i.container ?? ''))];
      for (const c of containers) {
        if (statuses[c]?.length && !fresh) continue;
        statuses[c] = await tracker.statuses(c || undefined).catch(() => statuses[c] ?? []);
      }
      store(provider, items, statuses);
      return { provider, ok: true, count: items.length };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      // When a fetch fails, the list stays as it was and is marked stale.
      saveSource(provider, { attemptedAt: now(), error: message });
      if (isStruktError(error) && error.code === 'UNAUTHORIZED')
        deps.integrations.markNeedsLogin(provider, message);
      return { provider, ok: false, error: message };
    }
  }

  function connectedTrackers(): string[] {
    return deps.integrations.connected('tracker').filter((id) => deps.providers.find('tracker', id));
  }

  /**
   * Built-in trackers first, then MCP ones: when two list the same item (the same Linear
   * account through its API and its MCP server), the first one's row is used.
   */
  function byPreference(ids: readonly string[]): string[] {
    return [...ids].sort((a, b) => Number(a.startsWith('mcp-')) - Number(b.startsWith('mcp-')));
  }

  /** Every item, row by row, for the trackers you connected (not filtered). */
  function rows(): WorkItemRow[] {
    const live = connectedTrackers();
    if (!live.length) return [];
    return db
      .select()
      .from(workItems)
      .where(and(eq(workItems.assigned, true), inArray(workItems.provider, live)))
      .all();
  }

  /** Rows a preferred tracker lists too (the same item in the same place): shown once, from that tracker. */
  function duplicates(items: readonly WorkItemRow[]): Set<string> {
    const rank = new Map(byPreference(connectedTrackers()).map((id, i) => [id, i]));
    const best: WorkItemRow[] = [];
    for (const i of items) {
      const at = best.findIndex((b) => sameItem(b, i));
      const have = at >= 0 ? best[at] : undefined;
      // One a space or the queue already uses wins, then the preferred tracker.
      if (!have) best.push(i);
      else if (!have.spaceId && (i.spaceId || rank.get(i.provider)! < rank.get(have.provider)!)) best[at] = i;
    }
    const kept = new Set(best);
    return new Set(items.filter((i) => !kept.has(i)).map((i) => i.id));
  }

  /** For each tracker whose every item another (preferred) tracker lists too: that one. */
  function sameAs(): Map<string, string> {
    const live = byPreference(connectedTrackers());
    const rows = new Map<string, { key: string; url: string }[]>();
    for (const id of live)
      rows.set(
        id,
        db
          .select({ key: workItems.key, url: workItems.url })
          .from(workItems)
          .where(and(eq(workItems.provider, id), eq(workItems.assigned, true)))
          .all(),
      );
    const out = new Map<string, string>();
    live.forEach((id, i) => {
      const mine = rows.get(id)!;
      if (!mine.length) return;
      const other = live.slice(0, i).find((o) => mine.every((m) => rows.get(o)!.some((x) => sameItem(x, m))));
      if (other) out.set(id, other);
    });
    return out;
  }

  function spaceRef(space: Space, item?: WorkItemRow): WorkRef {
    const state: WorkRef['state'] =
      space.status === 'archived'
        ? 'closed'
        : item?.statusType === 'done'
          ? 'merged'
          : space.status === 'in_review'
            ? 'ready_for_review'
            : space.status === 'done'
              ? 'handed_off'
              : 'working';
    return { state, branch: space.branch, spaceId: space.id, label: item?.key ?? space.title };
  }

  /**
   * Where everything a queue item can depend on stands: queue items, spaces and tracker items,
   * each by its own id.
   */
  function refs(): Map<string, WorkRef> {
    const map = new Map<string, WorkRef>();
    const allSpaces = db.select().from(spaces).all();
    const bySpace = new Map(allSpaces.map((s) => [s.id, s]));
    const items = db.select().from(workItems).all();
    const itemBySpace = new Map(items.filter((i) => i.spaceId).map((i) => [i.spaceId!, i]));
    for (const s of allSpaces) map.set(s.id, spaceRef(s, itemBySpace.get(s.id)));
    for (const i of items) {
      const s = i.spaceId ? bySpace.get(i.spaceId) : undefined;
      map.set(
        i.id,
        s
          ? spaceRef(s, i)
          : {
              state:
                i.statusType === 'done'
                  ? 'merged'
                  : i.statusType === 'canceled'
                    ? 'closed'
                    : i.statusType === 'review'
                      ? 'ready_for_review'
                      : 'queued',
              label: i.key,
            },
      );
    }
    const queue = db.select().from(queueItems).where(ne(queueItems.status, 'removed')).all();
    for (const q of queue) {
      const s = q.spaceId ? bySpace.get(q.spaceId) : undefined;
      const item = q.workItem ? items.find((i) => i.id === q.workItem!.id) : undefined;
      map.set(q.id, s ? spaceRef(s, item) : { state: 'queued', label: item?.key ?? q.title });
      // A tracker item waiting in the queue is "queued", whatever its tracker status says.
      if (item && !s && q.status !== 'started') map.set(item.id, { state: 'queued', label: item.key });
    }
    return map;
  }

  function toLogic(q: QueueRow, estimate?: number | null): LogicItem {
    // A brief has no points: its size is guessed from its words (Large takes two slots).
    if (!estimate && q.kind === 'brief') estimate = guessSize(q.title, q.instructions).estimate;
    return {
      id: q.id,
      kind: q.kind === 'brief' ? 'brief' : 'ticket',
      title: q.title,
      projectId: q.projectId,
      order: q.position,
      ...(estimate ? { estimate } : {}),
      dependsOn: q.dependsOn.map((d) => ({ ref: d.itemId, when: d.policy })),
      startOption: q.startOption,
      ...(q.notBefore !== null && q.notBefore !== undefined ? { notBefore: q.notBefore } : {}),
    };
  }

  function slots(): Board['slots'] & { paused: boolean } {
    const s = deps.settings.get();
    const used = db
      .select({ id: spaces.id })
      .from(spaces)
      .where(inArray(spaces.status, ['setting_up', 'working']))
      .all().length;
    return {
      mode: s['queue.slots.mode'],
      limit: s['queue.slots.mode'] === 'auto' ? s['queue.slots.ceiling'] : s['queue.slots.fixed'],
      used,
      paused: s['queue.paused'],
    };
  }

  const nameOf = (id: string) => deps.providers.manifest('tracker', id)?.displayName ?? id;

  function sources(): SourceView[] {
    const same = sameAs();
    return connectedTrackers().map((id) => {
      const s = source(id);
      return {
        provider: id,
        displayName: nameOf(id),
        syncedAt: s?.syncedAt ?? null,
        attemptedAt: s?.attemptedAt ?? null,
        error: s?.error ?? null,
        count: s?.count ?? 0,
        sameAs: same.get(id) ?? null,
        teams: [
          ...new Set(
            db
              .select({ key: workItems.key })
              .from(workItems)
              .where(eq(workItems.provider, id))
              .all()
              .map((r) => keyPrefix(r.key)),
          ),
        ].sort(),
      };
    });
  }

  const names = (list: readonly string[]) =>
    list.length <= 1 ? (list[0] ?? '') : `${list.slice(0, -1).join(', ')} and ${list.at(-1)}`;

  /**
   * Why Work has no tracker items, or what keeps some out: a tracker signed out, one connected
   * through MCP but not mapped, none connected, the first fetch still running, or nothing
   * assigned to you.
   */
  function notice(itemCount: number): WorkNotice | null {
    const servers = deps.trackerServers?.() ?? [];
    const live = connectedTrackers();
    const signedOut = [
      ...deps.integrations
        .list()
        .filter((i) => i.kind === 'tracker' && i.state === 'needs_login')
        .map((i) => i.displayName),
      ...servers.filter((s) => s.signedOut).map((s) => s.name),
    ];
    if (signedOut.length)
      return {
        reason: 'signed_out',
        text: `${names(signedOut)} ${signedOut.length > 1 ? 'need' : 'needs'} you to sign in again. Until then Work shows what it fetched last.`,
        action: { label: 'Sign in', kind: 'sign_in' },
      };
    const unmapped = servers.filter((s) => s.needsMapping && !s.signedOut);
    if (unmapped.length)
      return {
        reason: 'not_mapped',
        text: `${names(unmapped.map((s) => s.name))} ${unmapped.length > 1 ? 'are' : 'is'} connected but not mapped. Map it to see its issues in Work.`,
        action: { label: 'Map it', kind: 'map', serverId: unmapped[0]!.id },
      };
    if (itemCount) return null;
    if (!live.length)
      return {
        reason: 'no_tracker',
        text: 'No tracker is connected. Connect one to see the issues assigned to you.',
        action: { label: 'Connect a tracker', kind: 'connect' },
      };
    const waiting = live.filter((id) => !source(id)?.syncedAt);
    if (waiting.length)
      return {
        reason: 'syncing',
        text: `Fetching your issues from ${names(waiting.map(nameOf))}.`,
        action: null,
      };
    return {
      reason: 'none_assigned',
      text: `Nothing in ${names(live.map(nameOf))} is assigned to you. Issues assigned to you show here.`,
      action: { label: 'Refresh', kind: 'refresh' },
    };
  }

  function board(input: z.input<typeof BoardInput> = {}): Board {
    const filter = BoardInput.parse(input);
    const at = now();
    const projects = deps.projects.list();
    const statusMaps = new Map(projects.map((p) => [p.id, p.statusMap]));
    const items = rows();
    const itemById = new Map(items.map((i) => [i.id, i]));
    const allSpaces = db.select().from(spaces).where(ne(spaces.status, 'archived')).all();
    const queue = db
      .select()
      .from(queueItems)
      .where(ne(queueItems.status, 'removed'))
      .all()
      .sort((a, b) => a.position - b.position);
    const suggestMoves = deps.settings.get()['work.suggestMoves'];
    const statusesOf = new Map<string, Record<string, WorkStatus[]>>();
    const statusList = (i: WorkItemRow) => {
      if (!statusesOf.has(i.provider)) statusesOf.set(i.provider, source(i.provider)?.statuses ?? {});
      return statusesOf.get(i.provider)![i.container ?? ''] ?? [];
    };
    const refMap = refs();
    const cards: WorkCard[] = [];
    const usedItems = new Set<string>();
    const usedSpaces = new Set<string>();

    const base = (
      over: Partial<WorkCard> & Pick<WorkCard, 'id' | 'column' | 'title' | 'status'>,
    ): WorkCard => ({
      provider: null,
      key: null,
      url: null,
      projectId: null,
      statusType: null,
      priority: null,
      estimate: null,
      labels: [],
      workItemId: null,
      queueItemId: null,
      triggerId: null,
      spaceId: null,
      spaceStatus: null,
      position: null,
      waitingOn: [],
      blockedBy: [],
      runMode: null,
      startOption: null,
      cameBack: false,
      iteration: null,
      suggestion: null,
      edits: [],
      updatedAt: 0,
      ...over,
    });
    const editsOf = new Map<string, FieldEdit[]>();
    const editsFor = (provider: string): FieldEdit[] => {
      if (!editsOf.has(provider)) {
        const t = deps.providers.find('tracker', provider);
        editsOf.set(provider, t ? fieldEditsOf(t) : []);
      }
      return editsOf.get(provider)!;
    };
    const fromItem = (i: WorkItemRow): Partial<WorkCard> => ({
      provider: i.provider,
      key: i.key,
      url: i.url,
      projectId: i.projectId,
      status: i.statusName,
      statusType: i.statusType,
      priority: i.priority ?? null,
      estimate: i.estimate,
      labels: i.labels,
      workItemId: i.id,
      blockedBy: i.blockedBy.map((b) => ({ key: b.key, title: b.title ?? null })),
      edits: editsFor(i.provider),
      updatedAt: i.itemUpdatedAt,
    });
    const spaceColumn = (s: Space, item?: WorkItemRow): WorkColumn =>
      item?.cameBackAt
        ? 'todo'
        : s.status === 'in_review'
          ? 'review'
          : s.status === 'done'
            ? 'done'
            : 'progress';
    const spaceCard = (s: Space, item?: WorkItemRow, q?: QueueRow): WorkCard => {
      const column = spaceColumn(s, item);
      return base({
        id: `space:${s.id}`,
        column,
        title: s.title,
        projectId: s.projectId,
        ...(item ? fromItem(item) : {}),
        status: item && column !== 'progress' ? item.statusName : SPACE_LABEL[s.status],
        spaceId: s.id,
        spaceStatus: s.status,
        queueItemId: q?.id ?? null,
        runMode: s.runMode,
        cameBack: Boolean(item?.cameBackAt),
        iteration: s.iteration,
        suggestion:
          item && !item.cameBackAt && suggestMoves
            ? suggestStatus(item, s, statusList(item), statusMaps.get(item.projectId ?? s.projectId) ?? {})
            : null,
        updatedAt: Math.max(s.updatedAt, item?.itemUpdatedAt ?? 0),
        ...(!item && s.ticket?.key ? { key: s.ticket.key } : {}),
      });
    };

    // The queue: Queued in your order, and briefs saved to Todo.
    let position = 0;
    for (const q of queue) {
      const item = q.workItem ? itemById.get(q.workItem.id) : undefined;
      if (q.workItem && !item && q.status !== 'started') continue; // its tracker is disconnected
      if (q.status === 'started') {
        const s = allSpaces.find((x) => x.id === q.spaceId);
        // Its space was archived: the item, still yours, shows in Todo again below.
        if (!s) continue;
        if (item) usedItems.add(item.id);
        if (!usedSpaces.has(s.id)) {
          usedSpaces.add(s.id);
          cards.push(spaceCard(s, item, q));
        }
        continue;
      }
      if (item) usedItems.add(item.id);
      const r = readiness(toLogic(q, item?.estimate), refMap);
      const wait = q.dependsOn
        .filter((d) => r.waitingOn.includes(d.itemId))
        .map((d) => ({ ref: d.itemId, label: refMap.get(d.itemId)?.label ?? d.itemId, when: d.policy }));
      cards.push(
        base({
          id: q.id,
          column: q.status === 'queued' ? 'next' : 'todo',
          title: q.title,
          projectId: q.projectId,
          ...(item ? fromItem(item) : {}),
          status: item ? item.statusName : 'Brief',
          queueItemId: q.id,
          triggerId: q.triggerId ?? null,
          position: q.status === 'queued' ? position++ : null,
          waitingOn: wait,
          runMode: q.runMode,
          startOption: q.startOption,
          updatedAt: q.updatedAt,
        }),
      );
    }
    // Spaces linked to tracker items, and spaces of their own.
    const itemBySpace = new Map(items.filter((i) => i.spaceId).map((i) => [i.spaceId!, i]));
    for (const s of allSpaces) {
      if (usedSpaces.has(s.id)) continue;
      const item = itemBySpace.get(s.id);
      if (item) usedItems.add(item.id);
      if (s.status === 'done' && at - s.updatedAt > DONE_WINDOW_MS && !item?.cameBackAt) continue;
      cards.push(spaceCard(s, item));
    }
    // Assigned items not started yet, each key once.
    const twice = duplicates(items);
    const used = [...usedItems].map((id) => itemById.get(id)).filter((i) => i !== undefined);
    for (const i of items) {
      if (usedItems.has(i.id) || twice.has(i.id) || used.some((u) => sameItem(u, i))) continue;
      const finished = i.statusType === 'done' || i.statusType === 'canceled';
      if (finished && at - i.itemUpdatedAt > DONE_WINDOW_MS) continue;
      cards.push(
        base({
          id: `wi:${i.id}`,
          column: finished ? 'done' : 'todo',
          title: i.title,
          status: i.statusName,
          ...fromItem(i),
        }),
      );
    }

    const counts: Record<string, number> = {};
    for (const c of cards) counts[c.provider ?? 'none'] = (counts[c.provider ?? 'none'] ?? 0) + 1;
    const q = filter.query?.trim().toLowerCase();
    const shown = cards
      .filter(
        (c) =>
          !filter.provider || (filter.provider === 'none' ? !c.provider : c.provider === filter.provider),
      )
      .filter((c) => !filter.projectId || c.projectId === filter.projectId)
      .filter((c) => !q || `${c.key ?? ''} ${c.title}`.toLowerCase().includes(q))
      .sort((a, b) =>
        a.column === 'next' && b.column === 'next'
          ? a.position! - b.position!
          : a.column === 'done' || b.column === 'done'
            ? b.updatedAt - a.updatedAt
            : Number(b.cameBack) - Number(a.cameBack) || b.updatedAt - a.updatedAt,
      );
    const { paused, ...slotView } = slots();
    return {
      cards: shown,
      sources: sources(),
      counts,
      slots: slotView,
      paused,
      notice: notice(items.length - twice.size),
    };
  }

  /** The item's tracker, when it can make this change from Strukt. */
  function editable(row: WorkItemRow, edit: FieldEdit): TrackerProvider {
    const tracker = deps.providers.find('tracker', row.provider);
    if (!tracker || !connectedTrackers().includes(row.provider))
      throw new StruktError(
        'NOT_FOUND',
        `${row.provider} isn't connected. Connect it in Settings › Connections.`,
      );
    if (!fieldEditsOf(tracker).includes(edit))
      throw new StruktError(
        'INVALID_INPUT',
        `${tracker.displayName} can't change ${edit === 'title' ? 'titles' : edit === 'priority' ? 'priorities' : 'assignees'} from Strukt.`,
      );
    if (offline())
      throw new StruktError(
        'UNAVAILABLE',
        `You're offline. ${tracker.displayName} can't be changed until you're back.`,
      );
    return tracker;
  }

  /** Runs one change, saying plainly when the tracker turned it down: no right to, nothing changed. */
  async function refusing(tracker: TrackerProvider, key: string, run: () => Promise<void>): Promise<void> {
    try {
      await run();
    } catch (error) {
      if (isStruktError(error) && error.code === 'UNAUTHORIZED')
        throw new StruktError(
          'UNAUTHORIZED',
          /nothing was changed/i.test(error.message)
            ? error.message
            : `${tracker.displayName} turned it down: ${error.message.replace(/\.$/, '')}. Nothing was changed.`,
          { cause: error },
        );
      throw error;
    }
  }

  /** Someone from the list by id, email or name (case aside), or `me`. */
  function whoIs(people: readonly TrackerUser[], wanted: string): TrackerUser | null {
    const w = wanted.trim().toLowerCase();
    if (w === 'me') return people.find((u) => u.me) ?? null;
    return (
      people.find((u) => u.id.toLowerCase() === w) ??
      people.find((u) => u.email?.toLowerCase() === w) ??
      people.find((u) => u.name.toLowerCase() === w) ??
      people.find((u) => u.aliases?.some((a) => a.toLowerCase() === w)) ??
      null
    );
  }

  /** Keeps what the tracker shows now on the item's row, and records the change. */
  function saved(
    row: WorkItemRow,
    back: WorkItemDetail,
    type: string,
    change: Record<string, string>,
    extra: Partial<Pick<WorkItemRow, 'assigned' | 'priority'>> = {},
  ): void {
    db.update(workItems)
      .set({
        title: back.title,
        priority: back.priority ?? null,
        itemUpdatedAt: back.updatedAt.getTime() || row.itemUpdatedAt,
        updatedAt: now(),
        ...extra,
      })
      .where(eq(workItems.id, row.id))
      .run();
    database.events.append({
      type,
      subjectType: 'work_item',
      subjectId: row.id,
      data: { key: row.key, ...change },
    });
  }

  function itemRow(id: string): WorkItemRow {
    const row = db.select().from(workItems).where(eq(workItems.id, id)).get();
    if (row) return row;
    // A chat names an item by its key (ENG-12): that item, when only one tracker has it.
    const key = id.trim();
    const byKey = db
      .select()
      .from(workItems)
      .where(inArray(workItems.key, [...new Set([key, key.toUpperCase()])]))
      .all();
    if (byKey.length === 1) return byKey[0]!;
    if (byKey.length > 1)
      throw new StruktError(
        'INVALID_INPUT',
        `${id} is in more than one tracker. Name it as ${byKey.map((r) => r.id).join(' or ')}.`,
      );
    throw new StruktError('NOT_FOUND', `${id} isn't in Work. Refresh to fetch it.`);
  }

  /**
   * Fetches assigned items from every connected tracker (or one). Each tracker is fetched on
   * its own: when one fails, its list stays as it was and is marked stale, and the others still update.
   */
  function sync(input: z.input<typeof RefreshInput> = {}, fresh = false): Promise<SyncResult[]> {
    const { provider } = RefreshInput.parse(input);
    if (provider && !connectedTrackers().includes(provider))
      throw new StruktError('NOT_FOUND', `${provider} isn't connected.`);
    // One tracker asked for while another sync runs (one just mapped): it goes next.
    if (syncing && provider) {
      const before = syncing;
      return before.then((done) =>
        done.some((r) => r.provider === provider) ? done : sync({ provider }, fresh),
      );
    }
    if (syncing) return syncing;
    const targets = provider ? [provider] : connectedTrackers();
    syncing = Promise.all(targets.map((p) => syncOne(p, fresh))).finally(() => {
      syncing = null;
    });
    return syncing;
  }

  const service = {
    board,
    sources,
    refs,
    toLogic,
    slots,
    itemRow,
    spaceForKey,

    sync,

    /** An item with its description and comments, read from the tracker now. */
    async item(input: z.input<typeof WorkItemIdInput>): Promise<WorkItemDetail> {
      const row = itemRow(WorkItemIdInput.parse(input).workItemId);
      return deps.providers.get('tracker', row.provider).getItem(row.key);
    },

    /** The statuses an item can move to, in the tracker's order. */
    statuses(input: z.input<typeof WorkItemIdInput>): WorkStatus[] {
      const row = itemRow(WorkItemIdInput.parse(input).workItemId);
      return source(row.provider)?.statuses[row.container ?? ''] ?? [];
    },

    /** Picks the project for an item that couldn't be routed (or was routed wrong). */
    setProject(input: z.input<typeof SetItemProjectInput>): WorkItemRow {
      const data = SetItemProjectInput.parse(input);
      deps.projects.get(data.projectId);
      itemRow(data.workItemId);
      return db
        .update(workItems)
        .set({ projectId: data.projectId, updatedAt: now() })
        .where(eq(workItems.id, data.workItemId))
        .returning()
        .get();
    },

    /**
     * Moves an item's status in its tracker (after you confirmed it), then reads it back. The
     * move counts only when the tracker shows the new status.
     */
    async moveStatus(
      input: z.input<typeof MoveStatusInput>,
      viaOutbox = false,
    ): Promise<{ status: TrackerStatus; queued?: OutboxItem }> {
      const data = MoveStatusInput.parse(input);
      const row = itemRow(data.workItemId);
      const tracker = deps.providers.get('tracker', row.provider);
      if (!tracker.capabilities.has('setStatus'))
        throw new StruktError('INVALID_INPUT', `${tracker.displayName} can't change statuses from Strukt.`);
      const target = (source(row.provider)?.statuses[row.container ?? ''] ?? []).find(
        (s) => s.id === data.statusId,
      );
      if (!target)
        throw new StruktError('INVALID_INPUT', `${tracker.displayName} has no such status for ${row.key}.`);
      const current: TrackerStatus = { id: row.statusId, name: row.statusName, type: row.statusType };
      if (offline() && deps.outbox) {
        if (viaOutbox) throw offlineError(tracker.displayName);
        // Offline: it waits for your Send. Asked again, it's the same item with the newer status.
        const queued = deps.outbox.hold({
          kind: 'status_move',
          key: `status_move:${row.id}`,
          spaceId: row.spaceId,
          title: `Move ${row.key} to ${target.name}`,
          detail: `From ${row.statusName} in ${tracker.displayName}`,
          payload: { workItemId: row.id, statusId: data.statusId },
        });
        return { status: current, queued };
      }
      // Sent from the Outbox after it already moved (by you, elsewhere): nothing to do twice.
      if (viaOutbox && row.statusId === data.statusId) return { status: current };
      await tracker.setStatus(row.key, data.statusId);
      const back = await tracker.getItem(row.key);
      if (back.status.id !== data.statusId)
        throw new StruktError(
          'CONFLICT',
          `${tracker.displayName} still shows ${row.key} as ${back.status.name}. Nothing changed.`,
        );
      db.update(workItems)
        .set({
          statusId: back.status.id,
          statusName: back.status.name,
          statusType: back.status.type,
          itemUpdatedAt: back.updatedAt.getTime(),
          updatedAt: now(),
        })
        .where(eq(workItems.id, row.id))
        .run();
      database.events.append({
        type: 'work.status_moved',
        subjectType: 'work_item',
        subjectId: row.id,
        data: { from: row.statusName, to: back.status.name },
      });
      return { status: back.status };
    },

    /** People the item can be assigned to, in its tracker (you first). */
    async assignees(input: z.input<typeof WorkItemIdInput>): Promise<TrackerUser[]> {
      const row = itemRow(WorkItemIdInput.parse(input).workItemId);
      const tracker = editable(row, 'assignee');
      return tracker.assignees!(row.container ?? undefined);
    },

    /**
     * Changes an item's priority in its tracker (after you confirmed it), then reads it back.
     * `none` clears it.
     */
    async setPriority(input: z.input<typeof SetPriorityInput>): Promise<WorkItemDetail> {
      const data = SetPriorityInput.parse(input);
      const row = itemRow(data.workItemId);
      const tracker = editable(row, 'priority');
      const level: PriorityLevel | null = data.priority === 'none' ? null : data.priority;
      if ((row.priority?.level ?? null) === level) return tracker.getItem(row.key);
      await refusing(tracker, row.key, () => tracker.setPriority!(row.key, level));
      const back = await tracker.getItem(row.key);
      // Some trackers' items carry no priority: then the tracker's answer is what counts.
      if (back.priority && back.priority.level !== level)
        throw new StruktError(
          'CONFLICT',
          `${tracker.displayName} still shows ${row.key} as ${back.priority.name}. Nothing changed.`,
        );
      const shown =
        back.priority ?? (level ? { level, name: level[0]!.toUpperCase() + level.slice(1) } : null);
      saved(
        row,
        back,
        'work.priority_changed',
        { from: row.priority?.name ?? 'No priority', to: shown?.name ?? 'No priority' },
        { priority: shown },
      );
      return back;
    },

    /** Renames an item in its tracker (after you confirmed it), then reads it back. */
    async setTitle(input: z.input<typeof SetTitleInput>): Promise<WorkItemDetail> {
      const data = SetTitleInput.parse(input);
      const row = itemRow(data.workItemId);
      const tracker = editable(row, 'title');
      if (row.title === data.title) return tracker.getItem(row.key);
      await refusing(tracker, row.key, () => tracker.setTitle!(row.key, data.title));
      const back = await tracker.getItem(row.key);
      if (back.title !== data.title)
        throw new StruktError(
          'CONFLICT',
          `${tracker.displayName} still shows ${row.key} as "${back.title}". Nothing changed.`,
        );
      saved(row, back, 'work.title_changed', { from: row.title, to: back.title });
      return back;
    },

    /**
     * Assigns an item to someone its tracker lists for it (after you confirmed it), then reads it
     * back. Someone the tracker doesn't list is refused before anything is sent. Given to someone
     * else, it leaves your Work.
     */
    async setAssignee(input: z.input<typeof SetAssigneeInput>): Promise<WorkItemDetail> {
      const data = SetAssigneeInput.parse(input);
      const row = itemRow(data.workItemId);
      const tracker = editable(row, 'assignee');
      let user: TrackerUser | null = null;
      if (data.assignee !== null) {
        const people = await tracker.assignees!(row.container ?? undefined);
        user = whoIs(people, data.assignee);
        if (!user)
          throw new StruktError(
            'NOT_FOUND',
            `${tracker.displayName} has no one called "${data.assignee}" who can take ${row.key}. Pick someone it lists. Nothing was changed.`,
          );
      }
      await refusing(tracker, row.key, () => tracker.setAssignee!(row.key, user?.id ?? null));
      const back = await tracker.getItem(row.key);
      if (back.assignee !== undefined && (back.assignee?.id ?? null) !== (user?.id ?? null))
        throw new StruktError(
          'CONFLICT',
          `${tracker.displayName} still shows ${row.key} with ${back.assignee?.name ?? 'no one'}. Nothing changed.`,
        );
      // Given to someone else (or no one), it leaves your Work. Given back to you, it returns.
      const yours = user?.me === true;
      saved(row, back, 'work.assignee_changed', { to: user?.name ?? 'No one' }, { assigned: yours });
      return back;
    },

    /** A finished item came back: the same space starts iteration N+1 with what changed. */
    async startIteration(input: z.input<typeof WorkItemIdInput>): Promise<Space> {
      const row = itemRow(WorkItemIdInput.parse(input).workItemId);
      if (!row.spaceId || !row.cameBackAt)
        throw new StruktError('CONFLICT', `${row.key} hasn't come back. Start it as new work instead.`);
      const space = db.select().from(spaces).where(eq(spaces.id, row.spaceId)).get();
      if (!space) throw new StruktError('NOT_FOUND', `The space for ${row.key} is gone.`);
      if (space.status === 'archived')
        throw new StruktError(
          'CONFLICT',
          `${space.title} is archived. Restore it to start another iteration.`,
        );
      // The iteration starts first: if it can't (uncommitted changes), the item still waits.
      const updated = deps.newIteration
        ? await deps.newIteration(space.id, { workItem: row.id })
        : database.transaction(() => {
            const s = db
              .update(spaces)
              .set({ iteration: space.iteration + 1, status: 'ready', updatedAt: now() })
              .where(eq(spaces.id, space.id))
              .returning()
              .get();
            database.events.append({
              type: 'space.iteration_started',
              subjectType: 'space',
              subjectId: space.id,
              data: { iteration: s.iteration, workItem: row.id },
            });
            return s;
          });
      db.update(workItems).set({ cameBackAt: null, updatedAt: now() }).where(eq(workItems.id, row.id)).run();
      if (deps.send) {
        let comments = '';
        try {
          const detail = await deps.providers.get('tracker', row.provider).getItem(row.key);
          const recent = detail.comments.filter(
            (c) => c.createdAt.getTime() > (row.cameBackAt ?? 0) - 86_400_000,
          );
          comments = recent.map((c) => `- ${c.author}: ${c.body}`).join('\n');
        } catch {
          // The iteration still starts; the tracker's comments are a bonus.
        }
        await deps.send(
          space.id,
          `${row.key} came back as ${row.statusName}. This is iteration ${updated.iteration}.` +
            (updated.branch !== space.branch
              ? ` The last PR merged, so this iteration works on a new branch, ${updated.branch}, from ${updated.base}, and opens a new PR.`
              : '') +
            `${comments ? `\n\nNew comments:\n${comments}` : ''}\n\nFind out what is still missing and fix it.`,
        );
      }
      return updated;
    },

    /** Links a tracker item to the space that works on it. */
    linkSpace(id: string, spaceId: string): void {
      db.update(workItems).set({ spaceId, updatedAt: now() }).where(eq(workItems.id, id)).run();
    },

    /**
     * A space started on an item: moves it to its tracker's started status (the project's status
     * map first), the one move Strukt makes without asking (work.moveStarted). Nothing for an item
     * already started or further on, or a tracker that can't move statuses.
     */
    async moveStarted(workItemId: string): Promise<TrackerStatus | null> {
      if (!deps.settings.get()['work.moveStarted']) return null;
      const row = itemRow(workItemId);
      const tracker = deps.providers.find('tracker', row.provider);
      if (!tracker?.capabilities.has('setStatus')) return null;
      const statuses = source(row.provider)?.statuses[row.container ?? ''] ?? [];
      const statusMap =
        (row.projectId && deps.projects.list().find((p) => p.id === row.projectId)?.statusMap) || {};
      const target = suggestStatus(row, { status: 'working' }, statuses, statusMap);
      if (!target || target.type !== 'started') return null;
      return (await service.moveStatus({ workItemId: row.id, statusId: target.statusId })).status;
    },

    /** Spaces with a ticket key link to the tracker's item for that key. */
    linkByTicket(space: Space): void {
      const key = space.ticket?.key;
      if (!key) return;
      db.update(workItems)
        .set({ spaceId: space.id, updatedAt: now() })
        .where(and(eq(workItems.key, key.toUpperCase())))
        .run();
    },
  };
  return service;
}
export type WorkService = ReturnType<typeof createWork>;
