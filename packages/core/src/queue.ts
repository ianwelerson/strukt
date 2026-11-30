import {
  and,
  asc,
  DECIDE_MODES,
  DEPENDENCY_POLICIES,
  environments,
  eq,
  inArray,
  ne,
  queueItems,
  QUEUE_STATUSES,
  RUN_MODES,
  SPACE_MODES,
  spaces,
  sql,
  START_OPTIONS,
  type Database,
  type Dependency,
  type QueueItem,
  type Space,
} from '@strukt/db';
import type { ProviderRegistry } from '@strukt/providers';
import { AUTONOMY_LEVELS, DEFAULT_AUTONOMY, newId, StruktError } from '@strukt/shared';
import { rm } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { saveFile } from './ai/attachments';
import type { ProjectsService } from './projects';
import { findCycle, pickNext, readiness, type QueueItem as LogicItem } from './queue/queue';
import type { StartSpaceInput } from './spaces/lifecycle';
import type { QueueStartResult } from './queue/start';
import type { WorkService } from './work';

export const ListQueueInput = z
  .object({
    status: z.array(z.enum(QUEUE_STATUSES)).optional(),
    projectId: z.string().optional(),
  })
  .default({});

const DependsOn = z
  .array(
    z.object({
      /** A queue item, a space or a tracker item (`linear:HBR-12`). */
      itemId: z.string().min(1).max(200),
      policy: z.enum(DEPENDENCY_POLICIES).default('ready_for_review'),
    }),
  )
  .max(16);

const QueueOptions = {
  environmentId: z.string().optional(),
  /** The first prompt, in Markdown. */
  instructions: z.string().max(100_000).default(''),
  /** Normal or Fast; Settings › Work and queue's default (`spaces.runMode`) when left out. */
  runMode: z.enum(RUN_MODES).optional(),
  /** Ask me or Choose for me; the `spaces.decideMode` default when left out. */
  decideMode: z.enum(DECIDE_MODES).optional(),
  /** The approval level its space starts with (ADR 0058); `spaces.autonomy` when left out. */
  autonomy: z.enum(AUTONOMY_LEVELS).optional(),
  startOption: z.enum(START_OPTIONS).default('start'),
  /** Editor or AI; the project's default when left out. */
  mode: z.enum(SPACE_MODES).optional(),
  dependsOn: DependsOn.default([]),
  /** Save to Todo instead of adding to the queue. */
  saveForLater: z.boolean().default(false),
};

export const AddBriefInput = z.object({
  title: z.string().trim().min(1, 'Give the brief a title.').max(200),
  projectId: z.string().min(1),
  ...QueueOptions,
});
export type AddBriefInput = z.input<typeof AddBriefInput>;

export const AddWorkItemInput = z.object({
  workItemId: z.string().min(1).max(200),
  /** The project it starts in; the routed one when left out. */
  projectId: z.string().min(1).optional(),
  ...QueueOptions,
});
export type AddWorkItemInput = z.input<typeof AddWorkItemInput>;

export const UpdateQueueInput = z
  .object({
    itemId: z.string().min(1),
    title: z.string().trim().min(1).max(200).optional(),
    projectId: z.string().min(1).optional(),
    environmentId: z.string().min(1).nullable().optional(),
    instructions: z.string().max(100_000).optional(),
    runMode: z.enum(RUN_MODES).optional(),
    decideMode: z.enum(DECIDE_MODES).optional(),
    autonomy: z.enum(AUTONOMY_LEVELS).optional(),
    startOption: z.enum(START_OPTIONS).optional(),
    mode: z.enum(SPACE_MODES).nullable().optional(),
    dependsOn: DependsOn.optional(),
  })
  .strict();

export const QueueItemIdInput = z.object({ itemId: z.string().min(1) }).strict();
export const MoveQueueInput = z
  .object({ itemId: z.string().min(1), toIndex: z.number().int().min(0).max(10_000) })
  .strict();

export const AttachToBriefInput = z
  .object({
    itemId: z.string().min(1),
    name: z.string().min(1).max(255),
    /** The file's bytes, base64. */
    data: z.string().min(1).max(28_000_000),
  })
  .strict();
export const DetachFromBriefInput = z
  .object({ itemId: z.string().min(1), name: z.string().min(1).max(255) })
  .strict();

/**
 * The queue. `filesDir` is where briefs keep their attachments until they start (Strukt's data
 * folder); without it briefs take none.
 */
/** How a new item runs and decides when the request doesn't say (the settings, per project). */
export type QueueDefaults = (projectId: string) => {
  runMode: (typeof RUN_MODES)[number];
  decideMode: (typeof DECIDE_MODES)[number];
  autonomy?: (typeof AUTONOMY_LEVELS)[number];
};

export function createQueue(
  database: Database,
  projects: ProjectsService,
  store: { filesDir?: string; defaults?: QueueDefaults } = {},
) {
  const defaults: QueueDefaults = store.defaults ?? (() => ({ runMode: 'normal', decideMode: 'ask' }));
  const { db } = database;

  function get(id: string): QueueItem {
    const row = db.select().from(queueItems).where(eq(queueItems.id, id)).get();
    if (!row || row.status === 'removed') throw new StruktError('NOT_FOUND', `${id} isn't in the queue.`);
    return row;
  }

  function editable(id: string): QueueItem {
    const row = get(id);
    if (row.status === 'started')
      throw new StruktError('CONFLICT', `${row.title} has started. Change it in its space.`);
    return row;
  }

  function checkEnvironment(projectId: string, environmentId: string | null | undefined): void {
    if (!environmentId) return;
    const env = db.select().from(environments).where(eq(environments.id, environmentId)).get();
    if (!env || env.projectId !== projectId)
      throw new StruktError('NOT_FOUND', `Environment ${environmentId} isn't part of this project.`);
  }

  /** Dependencies must exist and must not loop back to the item (the queue can never deadlock). */
  function checkDependencies(selfId: string, deps: readonly Dependency[]): void {
    const queued = db.select().from(queueItems).where(ne(queueItems.status, 'removed')).all();
    for (const dep of deps) {
      if (dep.itemId === selfId) throw new StruktError('INVALID_INPUT', "An item can't depend on itself.");
      const known =
        queued.some((q) => q.id === dep.itemId) ||
        Boolean(db.select({ id: spaces.id }).from(spaces).where(eq(spaces.id, dep.itemId)).get()) ||
        /^[a-z][a-z0-9:-]*:[A-Za-z0-9_.-]+$/.test(dep.itemId);
      if (!known)
        throw new StruktError(
          'NOT_FOUND',
          `Can't depend on ${dep.itemId}: it isn't in the queue, a space or a tracker.`,
        );
    }
    const logic: LogicItem[] = queued.map((q) => ({
      id: q.id,
      kind: 'brief',
      title: q.title,
      projectId: q.projectId,
      order: q.position,
      dependsOn: (q.id === selfId ? deps : q.dependsOn).map((d) => ({ ref: d.itemId, when: d.policy })),
      startOption: q.startOption,
    }));
    if (!logic.some((l) => l.id === selfId))
      logic.push({
        id: selfId,
        kind: 'brief',
        title: '',
        projectId: '',
        order: 0,
        dependsOn: deps.map((d) => ({ ref: d.itemId, when: d.policy })),
        startOption: 'start',
      });
    // Tracker items in the queue are reached through their queue item.
    for (const q of queued.filter((x) => x.workItem)) {
      logic.push({ ...logic.find((l) => l.id === q.id)!, id: q.workItem!.id });
    }
    const cycle = findCycle(logic);
    if (cycle) {
      const names = cycle.map((id) => queued.find((q) => q.id === id || q.workItem?.id === id)?.title ?? id);
      throw new StruktError('INVALID_INPUT', `That would make a loop: ${names.join(' → ')}.`);
    }
  }

  const lastPosition = () =>
    db
      .select({ max: sql<number | null>`max(${queueItems.position})` })
      .from(queueItems)
      .get()?.max ?? 0;

  function insert(values: Omit<typeof queueItems.$inferInsert, 'id' | 'position'>, event: string): QueueItem {
    const id = newId('que');
    checkDependencies(id, values.dependsOn ?? []);
    const item = db
      .insert(queueItems)
      .values({ id, position: lastPosition() + 1, ...values })
      .returning()
      .get();
    database.events.append({
      type: event,
      subjectType: 'queue_item',
      subjectId: item.id,
      data: { title: item.title, projectId: item.projectId, status: item.status },
    });
    return item;
  }

  const options = (data: z.infer<z.ZodObject<typeof QueueOptions>>, projectId: string) => ({
    environmentId: data.environmentId ?? null,
    instructions: data.instructions,
    dependsOn: data.dependsOn,
    startOption: data.startOption,
    runMode: data.runMode ?? defaults(projectId).runMode,
    decideMode: data.decideMode ?? defaults(projectId).decideMode,
    autonomy: data.autonomy ?? defaults(projectId).autonomy ?? DEFAULT_AUTONOMY,
    mode: data.mode ?? null,
    status: data.saveForLater ? ('todo' as const) : ('queued' as const),
  });

  function setStatus(id: string, status: QueueItem['status'], extra: Partial<QueueItem> = {}): QueueItem {
    return db
      .update(queueItems)
      .set({ status, updatedAt: Date.now(), ...extra })
      .where(eq(queueItems.id, id))
      .returning()
      .get();
  }

  return {
    get,

    /** Queued in order, then Todo, then started items. Removed items are left out unless asked for. */
    list(input: z.input<typeof ListQueueInput> = {}): QueueItem[] {
      const filter = ListQueueInput.parse(input);
      const where = [];
      if (filter.status?.length) where.push(inArray(queueItems.status, filter.status));
      else where.push(ne(queueItems.status, 'removed'));
      if (filter.projectId) where.push(eq(queueItems.projectId, filter.projectId));
      const statusOrder = sql`case ${queueItems.status} when 'queued' then 0 when 'todo' then 1 when 'started' then 2 else 3 end`;
      return db
        .select()
        .from(queueItems)
        .where(and(...where))
        .orderBy(statusOrder, asc(queueItems.position))
        .all();
    },

    /** Adds a brief you wrote (no ticket needed) to the end of the queue, or to Todo. */
    addBrief(input: AddBriefInput): QueueItem {
      const data = AddBriefInput.parse(input);
      projects.get(data.projectId);
      return database.transaction(() => {
        checkEnvironment(data.projectId, data.environmentId);
        return insert(
          { kind: 'brief', title: data.title, projectId: data.projectId, ...options(data, data.projectId) },
          'queue.brief_added',
        );
      });
    },

    /** Adds a tracker item to the queue (or Todo) with how it should start. */
    addWorkItem(input: AddWorkItemInput, work: WorkService): QueueItem {
      const data = AddWorkItemInput.parse(input);
      const row = work.itemRow(data.workItemId);
      const projectId = data.projectId ?? row.projectId;
      if (!projectId)
        throw new StruktError('INVALID_INPUT', `Pick the project ${row.key} belongs to before queuing it.`);
      projects.get(projectId);
      return database.transaction(() => {
        const existing = db
          .select()
          .from(queueItems)
          .where(
            and(
              ne(queueItems.status, 'removed'),
              sql`json_extract(${queueItems.workItem}, '$.id') = ${row.id}`,
            ),
          )
          .get();
        if (existing?.status === 'started')
          throw new StruktError('CONFLICT', `${row.key} has already started in a space.`);
        if (existing) setStatus(existing.id, 'removed');
        checkEnvironment(projectId, data.environmentId);
        return insert(
          {
            kind: 'work_item',
            title: row.title,
            workItem: { provider: row.provider, id: row.id, key: row.key, url: row.url },
            projectId,
            ...options(data, projectId),
          },
          'queue.item_added',
        );
      });
    },

    /** Changes a queued item until it starts. */
    update(input: z.input<typeof UpdateQueueInput>): QueueItem {
      const data = UpdateQueueInput.parse(input);
      return database.transaction(() => {
        const row = editable(data.itemId);
        const projectId = data.projectId ?? row.projectId;
        if (data.projectId) projects.get(data.projectId);
        const environmentId =
          data.environmentId !== undefined ? data.environmentId : data.projectId ? null : row.environmentId;
        checkEnvironment(projectId, environmentId);
        if (data.dependsOn) checkDependencies(row.id, data.dependsOn);
        const { itemId: _id, ...fields } = data;
        void _id;
        const updated = db
          .update(queueItems)
          .set({ ...fields, projectId, environmentId, updatedAt: Date.now() })
          .where(eq(queueItems.id, row.id))
          .returning()
          .get();
        database.events.append({
          type: 'queue.item_changed',
          subjectType: 'queue_item',
          subjectId: row.id,
          data: { fields: Object.keys(fields) },
        });
        return updated;
      });
    },

    /** Moves an item to a new place in the queue (0 is next). Only that row is rewritten. */
    move(input: z.input<typeof MoveQueueInput>): QueueItem {
      const { itemId, toIndex } = MoveQueueInput.parse(input);
      return database.transaction(() => {
        const row = editable(itemId);
        const others = db
          .select()
          .from(queueItems)
          .where(and(eq(queueItems.status, 'queued'), ne(queueItems.id, itemId)))
          .orderBy(asc(queueItems.position))
          .all();
        const i = Math.min(toIndex, others.length);
        const before = others[i - 1]?.position;
        const after = others[i]?.position;
        const position =
          before === undefined && after === undefined
            ? 1
            : before === undefined
              ? after! - 1
              : after === undefined
                ? before + 1
                : (before + after) / 2;
        return setStatus(row.id, 'queued', { position });
      });
    },

    /** Back to Todo: it stays yours but leaves the queue. */
    saveForLater(input: z.input<typeof QueueItemIdInput>): QueueItem {
      const row = editable(QueueItemIdInput.parse(input).itemId);
      return setStatus(row.id, 'todo');
    },

    /** From Todo to the end of the queue. */
    queueAgain(input: z.input<typeof QueueItemIdInput>): QueueItem {
      const row = editable(QueueItemIdInput.parse(input).itemId);
      return setStatus(row.id, 'queued', { position: lastPosition() + 1 });
    },

    /** Takes an item out of the queue. A brief is gone; a tracker item goes back to Todo. */
    remove(input: z.input<typeof QueueItemIdInput>): QueueItem {
      const row = editable(QueueItemIdInput.parse(input).itemId);
      const removed = setStatus(row.id, 'removed');
      // A brief is gone, and so are its files.
      if (row.kind === 'brief' && store.filesDir)
        void rm(path.join(store.filesDir, 'briefs', row.id), { recursive: true, force: true }).catch(
          () => {},
        );
      database.events.append({
        type: 'queue.item_removed',
        subjectType: 'queue_item',
        subjectId: row.id,
        data: { title: row.title },
      });
      return removed;
    },

    /** Adds a file to a brief that hasn't started; it is copied into the space when it starts. */
    async attach(input: z.input<typeof AttachToBriefInput>): Promise<QueueItem> {
      const { itemId, name, data } = AttachToBriefInput.parse(input);
      const row = editable(itemId);
      if (row.kind !== 'brief') throw new StruktError('INVALID_INPUT', 'Only briefs take attachments.');
      if (!store.filesDir) throw new StruktError('UNAVAILABLE', 'Briefs can only take files in the app.');
      if (row.attachments.length >= 20)
        throw new StruktError('INVALID_INPUT', 'A brief takes up to 20 files.');
      const dir = path.join(store.filesDir, 'briefs', row.id);
      const file = await saveFile(dir, name, Buffer.from(data, 'base64'));
      const attachments = [...row.attachments, { name: file, path: path.join(dir, file) }];
      db.update(queueItems)
        .set({ attachments, updatedAt: Date.now() })
        .where(eq(queueItems.id, row.id))
        .run();
      return get(row.id);
    },

    /** Takes a file off a brief that hasn't started. */
    async detach(input: z.input<typeof DetachFromBriefInput>): Promise<QueueItem> {
      const { itemId, name } = DetachFromBriefInput.parse(input);
      const row = editable(itemId);
      const gone = row.attachments.find((a) => a.name === name);
      if (!gone) throw new StruktError('NOT_FOUND', `${name} isn't attached to this brief.`);
      db.update(queueItems)
        .set({ attachments: row.attachments.filter((a) => a !== gone), updatedAt: Date.now() })
        .where(eq(queueItems.id, row.id))
        .run();
      await rm(gone.path, { force: true });
      return get(row.id);
    },

    markStarted(id: string, spaceId: string): QueueItem {
      return setStatus(id, 'started', { spaceId, notBefore: null });
    },

    /**
     * Sets or clears when a queued item may start (D36.4). Only an approved day plan sets it, and
     * the queue still runs its usual checks at that time.
     */
    setNotBefore(id: string, at: number | null): QueueItem {
      const item = get(id);
      return db
        .update(queueItems)
        .set({ notBefore: at, updatedAt: Date.now() })
        .where(eq(queueItems.id, item.id))
        .returning()
        .get();
    },

    countQueued(): number {
      return db.select({ id: queueItems.id }).from(queueItems).where(eq(queueItems.status, 'queued')).all()
        .length;
    },
  };
}
export type QueueService = ReturnType<typeof createQueue>;

/** Says whether the next queued item may start now (slots, memory). The governor provides one. */
export type QueueAdmission = (
  item: LogicItem,
  context: { used: number; limit: number; mode: 'auto' | 'fixed'; settingUp: number },
) => { admit: true } | { admit: false; reason: string; projectFull?: boolean };

/** Slots only: one setup at a time, and a big item (estimate 5+) uses two slots. */
export const slotAdmission: QueueAdmission = (item, ctx) => {
  if (ctx.settingUp > 0) return { admit: false, reason: 'Another space is setting up' };
  const need = (item.estimate ?? 0) >= 5 ? 2 : 1;
  if (ctx.used + need > ctx.limit)
    return { admit: false, reason: `${ctx.used} of ${ctx.limit} slots are in use` };
  return { admit: true };
};

export interface QueueRunnerDeps {
  database: Database;
  queue: QueueService;
  work: WorkService;
  providers: ProviderRegistry;
  /** Starts a space (the space lifecycle). */
  startSpace: (
    input: StartSpaceInput,
    origin?: { queueItemId?: string; attachments?: { name: string; path: string }[] },
  ) => Promise<Space>;
  admit?: QueueAdmission;
  /** Reads a space by id. */
  startedSpace: (spaceId: string) => Space;
  /** Work is turned on (ADR 0002): off starts nothing from the queue. */
  workOn: () => boolean;
  /** The clock scheduled starts are read against (a fake one in tests). */
  now?: () => number;
}

/** Comments a space's first message carries from its ticket: the newest few, clipped. */
const FIRST_COMMENTS = 5;
const clipComment = (text: string) => {
  const one = text.replace(/\s+/g, ' ').trim();
  return one.length > 400 ? `${one.slice(0, 399)}…` : one;
};

/**
 * Briefs start with their text. Tracker items with their key, link, priority, description and
 * newest comments too.
 */
export async function firstPrompt(
  item: QueueItem,
  deps: Pick<QueueRunnerDeps, 'work' | 'providers'>,
): Promise<string> {
  if (!item.workItem) return item.instructions;
  const lines = [`${item.workItem.key}: ${item.title}`, item.workItem.url ?? ''];
  try {
    const row = deps.work.itemRow(item.workItem.id);
    if (row.priority) lines.push(`Priority: ${row.priority.name}`);
    const detail = await deps.providers.get('tracker', row.provider).getItem(row.key);
    if (detail.project) lines.push(`Project in ${row.provider}: ${detail.project.name}`);
    if (detail.description.trim()) lines.push('', detail.description.trim());
    const recent = detail.comments.slice(-FIRST_COMMENTS);
    if (recent.length)
      lines.push(
        '',
        'Comments on the ticket:',
        ...recent.map((c) => `- ${c.author}: ${clipComment(c.body)}`),
      );
  } catch {
    // Starts from the title and link when the tracker can't be reached.
  }
  if (item.instructions.trim()) lines.push('', item.instructions.trim());
  return lines.filter((l, i) => l || i > 1).join('\n');
}

/** Starting queued work: the next one when it may start, or one you start now. */
export function createQueueRunner(deps: QueueRunnerDeps) {
  const { db } = deps.database;
  const admit = deps.admit ?? slotAdmission;
  let starting: Promise<unknown> | null = null;
  /** Items starting right now, claimed before the first await so one item never starts twice. */
  const claimed = new Set<string>();

  async function start(item: QueueItem, stackedOn: string | undefined, manual: boolean): Promise<Space> {
    if (claimed.has(item.id)) throw new StruktError('CONFLICT', `${item.title} is starting already.`);
    claimed.add(item.id);
    try {
      return await startClaimed(item, stackedOn, manual);
    } finally {
      claimed.delete(item.id);
    }
  }

  async function startClaimed(
    item: QueueItem,
    stackedOn: string | undefined,
    manual: boolean,
  ): Promise<Space> {
    const brief = await firstPrompt(item, deps);
    const space = await deps.startSpace(
      {
        projectId: item.projectId,
        title: item.title,
        ...(item.environmentId && !stackedOn ? { environmentId: item.environmentId } : {}),
        ...(item.workItem?.key ? { ticket: item.workItem.key } : {}),
        ...(stackedOn ? { stackedOn } : {}),
        start: item.startOption,
        ...(brief.trim() ? { brief } : {}),
        ...(item.mode ? { mode: item.mode } : {}),
        autonomy: item.autonomy,
      },
      {
        ...(manual ? {} : { queueItemId: item.id }),
        ...(item.attachments.length ? { attachments: item.attachments } : {}),
      },
    );
    deps.database.transaction(() => {
      db.update(spaces)
        .set({ runMode: item.runMode, decideMode: item.decideMode })
        .where(eq(spaces.id, space.id))
        .run();
      deps.queue.markStarted(item.id, space.id);
      if (item.workItem) deps.work.linkSpace(item.workItem.id, space.id);
      deps.database.events.append({
        type: 'queue.item_started',
        subjectType: 'queue_item',
        subjectId: item.id,
        data: {
          spaceId: space.id,
          title: item.title,
          projectId: item.projectId,
          manual,
          ...(stackedOn ? { stackedOn } : {}),
        },
      });
    });
    // Its tracker shows it started (work.moveStarted). A move that fails never stops the space.
    if (item.workItem) {
      const workItemId = item.workItem.id;
      void deps.work.moveStarted(workItemId).catch((error: unknown) =>
        deps.database.events.append({
          type: 'work.status_move_failed',
          subjectType: 'work_item',
          subjectId: workItemId,
          data: { message: error instanceof Error ? error.message : String(error) },
        }),
      );
    }
    return space;
  }

  function context() {
    const slots = deps.work.slots();
    const settingUp = db
      .select({ id: spaces.id })
      .from(spaces)
      .where(eq(spaces.status, 'setting_up'))
      .all().length;
    return { ...slots, settingUp };
  }

  function queued(): { rows: QueueItem[]; logic: LogicItem[] } {
    const rows = deps.queue.list({ status: ['queued'] });
    const logic = rows.map((q) => deps.work.toLogic(q, q.workItem ? safeEstimate(q.workItem.id) : undefined));
    return { rows, logic };
  }
  const safeEstimate = (id: string) => {
    try {
      return deps.work.itemRow(id).estimate;
    } catch {
      return undefined;
    }
  };

  const api = {
    /** What starts next and, when nothing can, what holds it back. */
    next(): { itemId: string | null; heldBy: string | null; stackOn: string | null } {
      const ctx = context();
      if (ctx.paused) return { itemId: null, heldBy: 'The queue is paused', stackOn: null };
      const { logic } = queued();
      const pick = pickNext(logic, deps.work.refs(), (i) => admit(i, ctx), (deps.now ?? Date.now)());
      return { itemId: pick.item?.id ?? null, heldBy: pick.heldBy ?? null, stackOn: pick.stackOn ?? null };
    },

    /**
     * The engine's start (the governor's admission check passed in): the first item in your order
     * whose dependencies are met, when the check lets it through. Items waiting on a dependency are
     * skipped and use no slot. An item that can't start (its project is gone, its branch is taken)
     * moves back to Todo with the reason, so it never blocks the queue. One start at a time.
     */
    async startQueued(
      check: (
        item: { projectId: string; estimate?: number } & Partial<LogicItem>,
      ) => { admit: true } | { admit: false; reason: string; projectFull?: boolean },
    ): Promise<QueueStartResult> {
      if (starting || !deps.workOn()) return {};
      if (deps.work.slots().paused) return { heldBy: 'The queue is paused' };
      const all = queued();
      const rows = all.rows.filter((r) => !claimed.has(r.id));
      const logic = all.logic.filter((l) => !claimed.has(l.id));
      if (!rows.length) return {};
      const pick = pickNext(logic, deps.work.refs(), (i) => check(i), (deps.now ?? Date.now)());
      const row = pick.item && rows.find((r) => r.id === pick.item!.id);
      if (!row) return pick.heldBy ? { heldBy: pick.heldBy } : {};
      const run = start(row, pick.stackOnSpace, false);
      starting = run.catch(() => {});
      try {
        const space = await run;
        return { started: { itemId: row.id, spaceId: space.id, title: row.title } };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        deps.database.transaction(() => {
          db.update(queueItems)
            .set({ status: 'todo', updatedAt: Date.now() })
            .where(eq(queueItems.id, row.id))
            .run();
          deps.database.events.append({
            type: 'queue.item_failed',
            subjectType: 'queue_item',
            subjectId: row.id,
            data: { title: row.title, message },
          });
        });
        return { heldBy: `${row.title} couldn't start: ${message}` };
      } finally {
        starting = null;
      }
    },

    /** Starts the next item through this runner's own requirement (slots, or the one core was given). */
    async startNext(): Promise<Space | null> {
      const ctx = context();
      const result = await api.startQueued((i) => admit(i as LogicItem, ctx));
      return result.started ? deps.startedSpace(result.started.spaceId) : null;
    },

    /**
     * Starts an item now, without waiting for its turn or a slot: you asked for it (ADR 0002).
     * It still stacks on a dependency that is ready.
     */
    async startNow(input: z.input<typeof QueueItemIdInput>): Promise<Space> {
      const row = deps.queue.get(QueueItemIdInput.parse(input).itemId);
      if (row.status === 'started') throw new StruktError('CONFLICT', `${row.title} has already started.`);
      const r = readiness(deps.work.toLogic(row), deps.work.refs());
      return start(row, r.ready ? r.stackOnSpace : undefined, true);
    },

    /** Starts a tracker item at once, without queuing it first. */
    async startWorkItem(input: { workItemId: string; projectId?: string }): Promise<Space> {
      const item = deps.queue.addWorkItem({ ...input, saveForLater: true }, deps.work);
      return start(item, undefined, true);
    },
  };
  return api;
}
export type QueueRunner = ReturnType<typeof createQueueRunner>;
