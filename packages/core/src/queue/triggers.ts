/**
 * Scheduled and triggered briefs (D34.3, ADR 0067). A trigger is a brief that adds itself to Up
 * next: on a schedule (every so many minutes, or a cron line in local time), or when an event
 * Strukt already polls happens (a PR merged, a check failed, a review asked of you, a tracker
 * item assigned to you). The engine looks once a minute. Nothing starts by itself beyond what
 * The queue already does: the brief waits its turn like one you added.
 */
import {
  briefTriggers,
  DECIDE_MODES,
  eq,
  queueItems,
  RUN_MODES,
  spaces,
  SPACE_MODES,
  START_OPTIONS,
  TRIGGER_EVENTS,
  workItems,
  type BriefTrigger,
  type BriefTriggerWhen,
  type Database,
  type EventRow,
  type QueueItem,
  type TriggerEvent,
} from '@strukt/db';
import { AUTONOMY_LEVELS, newId, StruktError } from '@strukt/shared';
import { z } from 'zod';
import type { ProjectsService } from '../projects';
import { MIN_EVERY_MINUTES, nextRun, parseCron } from './schedule';

/** The event log types each trigger event reads. */
const EVENT_TYPES: Record<TriggerEvent, string> = {
  pr_merged: 'pr.merged',
  pr_closed: 'pr.closed',
  pr_checks_failed: 'ci.run_finished',
  review_requested: 'code_review.added',
  tracker_item_assigned: 'work.item_assigned',
  tracker_item_came_back: 'work.came_back',
};

/** Events read per trigger per look, so a long gap never floods Queued. */
const EVENTS_PER_LOOK = 200;

const When = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('every'),
      minutes: z
        .number()
        .int()
        .min(MIN_EVERY_MINUTES)
        .max(60 * 24 * 31),
    })
    .strict(),
  z
    .object({
      kind: z.literal('cron'),
      cron: z
        .string()
        .trim()
        .min(9)
        .max(200)
        .superRefine((line, ctx) => {
          try {
            parseCron(line);
          } catch (error) {
            ctx.addIssue({ code: 'custom', message: (error as Error).message });
          }
        }),
    })
    .strict(),
  z
    .object({
      kind: z.literal('event'),
      event: z.enum(TRIGGER_EVENTS),
      /** Match the event in any project, not only the trigger's. */
      anyProject: z.boolean().optional(),
    })
    .strict(),
]);

const Options = z
  .object({
    environmentId: z.string().min(1).nullable().optional(),
    runMode: z.enum(RUN_MODES).optional(),
    decideMode: z.enum(DECIDE_MODES).optional(),
    autonomy: z.enum(AUTONOMY_LEVELS).optional(),
    startOption: z.enum(START_OPTIONS).optional(),
    mode: z.enum(SPACE_MODES).optional(),
  })
  .strict();

export const AddTriggerInput = z
  .object({
    title: z.string().trim().min(1, 'Give the brief a title.').max(200),
    projectId: z.string().min(1),
    instructions: z.string().max(100_000).default(''),
    when: When,
    options: Options.default({}),
    enabled: z.boolean().default(true),
  })
  .strict();
export type AddTriggerInput = z.input<typeof AddTriggerInput>;

export const UpdateTriggerInput = z
  .object({
    triggerId: z.string().min(1),
    title: z.string().trim().min(1).max(200).optional(),
    instructions: z.string().max(100_000).optional(),
    when: When.optional(),
    options: Options.optional(),
    enabled: z.boolean().optional(),
  })
  .strict();

/**
 * The same inputs with flat fields, for the API, the CLI and Home: give one of `everyMinutes`,
 * `cron` or `event`, and how the brief runs beside them.
 */
const FlatWhen = {
  /** Add it every so many minutes (5 at least). */
  everyMinutes: z
    .number()
    .int()
    .min(MIN_EVERY_MINUTES)
    .max(60 * 24 * 31)
    .optional(),
  /** Add it on a five-field cron line in local time (`0 9 * * 1-5`). */
  cron: z.string().trim().min(9).max(200).optional(),
  /** Add it when this happens. */
  event: z.enum(TRIGGER_EVENTS).optional(),
  /** With `event`: match it in any project, not only this one. */
  anyProject: z.boolean().optional(),
};
const FlatOptions = Options.shape;

type FlatWhenInput = {
  everyMinutes?: number | undefined;
  cron?: string | undefined;
  event?: TriggerEvent | undefined;
  anyProject?: boolean | undefined;
};

/** The `when` the flat fields give, or undefined when they give none. Throws when they give two. */
export function whenFromFlat(flat: FlatWhenInput): BriefTriggerWhen | undefined {
  const given = [flat.everyMinutes !== undefined, flat.cron !== undefined, flat.event !== undefined].filter(
    Boolean,
  );
  if (given.length > 1)
    throw new StruktError('INVALID_INPUT', 'Give one of every minutes, a cron line or an event, not more.');
  if (flat.everyMinutes !== undefined) return { kind: 'every', minutes: flat.everyMinutes };
  if (flat.cron !== undefined) return { kind: 'cron', cron: flat.cron };
  if (flat.event !== undefined)
    return {
      kind: 'event',
      event: flat.event,
      ...(flat.anyProject !== undefined ? { anyProject: flat.anyProject } : {}),
    };
  return undefined;
}

const pickOptions = (flat: z.infer<typeof Options>) => {
  const out: z.infer<typeof Options> = {};
  for (const key of Object.keys(FlatOptions) as (keyof typeof FlatOptions)[])
    if (flat[key] !== undefined) (out as Record<string, unknown>)[key] = flat[key];
  return out;
};

export const AddTriggerFlatInput = z
  .object({
    title: z.string().trim().min(1, 'Give the brief a title.').max(200),
    projectId: z.string().min(1),
    instructions: z.string().max(100_000).default(''),
    ...FlatWhen,
    ...FlatOptions,
    enabled: z.boolean().default(true),
  })
  .strict();

export const UpdateTriggerFlatInput = z
  .object({
    triggerId: z.string().min(1),
    title: z.string().trim().min(1).max(200).optional(),
    instructions: z.string().max(100_000).optional(),
    ...FlatWhen,
    ...FlatOptions,
    enabled: z.boolean().optional(),
  })
  .strict();

/** Add input from the flat fields. */
export function addFromFlat(input: z.input<typeof AddTriggerFlatInput>): AddTriggerInput {
  const flat = AddTriggerFlatInput.parse(input);
  const when = whenFromFlat(flat);
  if (!when)
    throw new StruktError(
      'INVALID_INPUT',
      'Say when it adds itself: every minutes, a cron line or an event.',
    );
  return {
    title: flat.title,
    projectId: flat.projectId,
    instructions: flat.instructions,
    when,
    options: pickOptions(flat),
    enabled: flat.enabled,
  };
}

/** Update input from the flat fields. Options given replace only those options. */
export function updateFromFlat(
  input: z.input<typeof UpdateTriggerFlatInput>,
  before: Pick<BriefTrigger, 'options'>,
): z.input<typeof UpdateTriggerInput> {
  const flat = UpdateTriggerFlatInput.parse(input);
  const when = whenFromFlat(flat);
  const options = pickOptions(flat);
  return {
    triggerId: flat.triggerId,
    ...(flat.title !== undefined ? { title: flat.title } : {}),
    ...(flat.instructions !== undefined ? { instructions: flat.instructions } : {}),
    ...(when ? { when } : {}),
    ...(Object.keys(options).length ? { options: { ...before.options, ...options } } : {}),
    ...(flat.enabled !== undefined ? { enabled: flat.enabled } : {}),
  };
}

export const TriggerIdInput = z.object({ triggerId: z.string().min(1) }).strict();
export const ListTriggersInput = z
  .object({ projectId: z.string().min(1).optional() })
  .strict()
  .default({});

/** What the trigger needs from the rest of the core. */
export interface TriggerDeps {
  projects: Pick<ProjectsService, 'get'>;
  /** Adds a brief to the queue, as Add a brief does. */
  addBrief(input: {
    title: string;
    projectId: string;
    instructions: string;
    environmentId?: string;
    runMode?: (typeof RUN_MODES)[number];
    decideMode?: (typeof DECIDE_MODES)[number];
    autonomy?: (typeof AUTONOMY_LEVELS)[number];
    startOption?: (typeof START_OPTIONS)[number];
    mode?: (typeof SPACE_MODES)[number];
  }): QueueItem;
  /** Whether triggers run (`work.triggers`, and Work and queue on), and the daily limit. */
  settings(): { on: boolean; perDay: number };
  now?: () => number;
}

/** A trigger as the API shows it. */
export type TriggerView = BriefTrigger;

/** What one look did, for logs and tests. */
export interface TriggerTick {
  added: { triggerId: string; itemId: string }[];
  skipped: { triggerId: string; why: string }[];
}

/** The local day of `at` (YYYY-MM-DD), for the daily limit. */
const dayOf = (at: number) => {
  const d = new Date(at);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

export function createTriggers(database: Database, deps: TriggerDeps) {
  const { db } = database;
  const now = deps.now ?? Date.now;

  function get(id: string): BriefTrigger {
    const row = db.select().from(briefTriggers).where(eq(briefTriggers.id, id)).get();
    if (!row) throw new StruktError('NOT_FOUND', `There is no scheduled or triggered brief ${id}.`);
    return row;
  }

  /** A schedule's next time from `at`; null for events and when it is off. */
  const nextFor = (when: BriefTriggerWhen, enabled: boolean, at: number): number | null =>
    !enabled || when.kind === 'event' ? null : nextRun(when, at);

  function save(id: string, values: Partial<BriefTrigger>): BriefTrigger {
    return db
      .update(briefTriggers)
      .set({ ...values, updatedAt: now() })
      .where(eq(briefTriggers.id, id))
      .returning()
      .get()!;
  }

  /** Where an event happened and what it says, or null when it doesn't match the trigger. */
  function eventContext(
    trigger: BriefTrigger,
    when: Extract<BriefTriggerWhen, { kind: 'event' }>,
    e: EventRow,
  ): { label: string; detail: string } | null {
    const data = e.data as Record<string, unknown>;
    const inProject = (projectId: string | null | undefined) =>
      when.anyProject === true || projectId === trigger.projectId;
    switch (when.event) {
      case 'pr_merged':
      case 'pr_closed':
      case 'pr_checks_failed': {
        if (when.event === 'pr_checks_failed' && data.passed !== false) return null;
        const space = e.subjectId
          ? db.select().from(spaces).where(eq(spaces.id, e.subjectId)).get()
          : undefined;
        if (!space || !inProject(space.projectId)) return null;
        const number = (data.number ?? data.pr) as number | undefined;
        const pr = number ? `PR #${number}` : 'The PR';
        const what =
          when.event === 'pr_merged'
            ? `${pr} was merged`
            : when.event === 'pr_closed'
              ? `${pr} was closed without merging`
              : `${pr}'s check ${typeof data.name === 'string' ? `"${data.name}" ` : ''}failed`;
        return {
          label: `${pr} ${when.event === 'pr_merged' ? 'merged' : when.event === 'pr_closed' ? 'closed' : 'check failed'}`,
          detail: `${what}, in the space "${space.title}" (${space.id}) on branch ${space.branch}.`,
        };
      }
      case 'review_requested': {
        // A review request belongs to a repo, not a project: it matches any trigger for it.
        const repo = typeof data.repo === 'string' ? data.repo : 'a repo';
        const number = typeof data.number === 'number' ? data.number : null;
        return {
          label: `review of ${repo}${number ? ` #${number}` : ''}`,
          detail: `A pull request waits for your review: ${repo}${number ? ` #${number}` : ''} (Code Review item ${e.subjectId ?? ''}).`,
        };
      }
      case 'tracker_item_assigned':
      case 'tracker_item_came_back': {
        const item = e.subjectId
          ? db.select().from(workItems).where(eq(workItems.id, e.subjectId)).get()
          : undefined;
        if (!item || !inProject(item.projectId)) return null;
        return {
          label: item.key,
          detail:
            when.event === 'tracker_item_assigned'
              ? `${item.key} "${item.title}" was assigned to you${item.url ? ` (${item.url})` : ''}.`
              : `${item.key} "${item.title}" came back after it was done${item.url ? ` (${item.url})` : ''}.`,
        };
      }
    }
  }

  /** Adds the trigger's brief to the queue, within the daily limit. Returns why not, or the item. */
  function fire(
    trigger: BriefTrigger,
    at: number,
    perDay: number,
    context?: { label: string; detail: string },
  ): { item: QueueItem } | { why: string } {
    const day = dayOf(at);
    const count = trigger.day === day ? trigger.dayCount : 0;
    if (count >= perDay) {
      const why = `It already added ${perDay} briefs today, the daily limit.`;
      save(trigger.id, { lastSkipped: why, day, dayCount: count });
      return { why };
    }
    const options = trigger.options;
    const instructions = context
      ? `${trigger.instructions.trimEnd()}\n\n---\nWhy this brief was added: ${context.detail}`.trimStart()
      : trigger.instructions;
    let item: QueueItem;
    try {
      item = deps.addBrief({
        title: context ? `${trigger.title}: ${context.label}`.slice(0, 200) : trigger.title,
        projectId: trigger.projectId,
        instructions,
        ...(options.environmentId ? { environmentId: options.environmentId } : {}),
        ...(options.runMode ? { runMode: options.runMode } : {}),
        ...(options.decideMode ? { decideMode: options.decideMode } : {}),
        ...(options.autonomy ? { autonomy: options.autonomy } : {}),
        ...(options.startOption ? { startOption: options.startOption } : {}),
        ...(options.mode ? { mode: options.mode } : {}),
      });
    } catch (error) {
      const why = `The queue didn't take it: ${error instanceof Error ? error.message : String(error)}`;
      save(trigger.id, { lastSkipped: why });
      return { why };
    }
    db.update(queueItems).set({ triggerId: trigger.id }).where(eq(queueItems.id, item.id)).run();
    save(trigger.id, { lastRunAt: at, lastItemId: item.id, lastSkipped: null, day, dayCount: count + 1 });
    database.events.append({
      type: 'trigger.fired',
      subjectType: 'brief_trigger',
      subjectId: trigger.id,
      data: { itemId: item.id, title: item.title, ...(context ? { because: context.label } : {}) },
    });
    return { item: { ...item, triggerId: trigger.id } };
  }

  /** The previous brief a schedule added is still waiting in the queue. */
  function stillWaiting(trigger: BriefTrigger): boolean {
    if (!trigger.lastItemId) return false;
    const item = db.select().from(queueItems).where(eq(queueItems.id, trigger.lastItemId)).get();
    return item?.status === 'queued' || item?.status === 'todo';
  }

  return {
    list(input: z.input<typeof ListTriggersInput> = {}): TriggerView[] {
      const { projectId } = ListTriggersInput.parse(input);
      const rows = db.select().from(briefTriggers).all();
      return rows
        .filter((r) => !projectId || r.projectId === projectId)
        .sort((a, b) => a.createdAt - b.createdAt);
    },

    get,

    add(input: AddTriggerInput): TriggerView {
      const data = AddTriggerInput.parse(input);
      deps.projects.get(data.projectId);
      const at = now();
      return database.transaction(() => {
        const row = db
          .insert(briefTriggers)
          .values({
            id: newId('trg'),
            title: data.title,
            projectId: data.projectId,
            instructions: data.instructions,
            when: data.when,
            options: data.options,
            enabled: data.enabled,
            nextRunAt: nextFor(data.when, data.enabled, at),
            // Only events from now on count.
            eventCursor: database.events.lastSeq(),
            createdAt: at,
            updatedAt: at,
          })
          .returning()
          .get();
        database.events.append({
          type: 'trigger.added',
          subjectType: 'brief_trigger',
          subjectId: row.id,
          data: { title: row.title, when: row.when },
        });
        return row;
      });
    },

    update(input: z.input<typeof UpdateTriggerInput>): TriggerView {
      const { triggerId, ...change } = UpdateTriggerInput.parse(input);
      const before = get(triggerId);
      const when = change.when ?? before.when;
      const enabled = change.enabled ?? before.enabled;
      const at = now();
      const rescheduled =
        change.when !== undefined || (change.enabled !== undefined && change.enabled !== before.enabled);
      return save(triggerId, {
        ...(change.title !== undefined ? { title: change.title } : {}),
        ...(change.instructions !== undefined ? { instructions: change.instructions } : {}),
        ...(change.options !== undefined ? { options: change.options } : {}),
        when,
        enabled,
        ...(rescheduled ? { nextRunAt: nextFor(when, enabled, at) } : {}),
        // Turned back on, or now waiting for another event: only events from now count.
        ...(rescheduled && when.kind === 'event' ? { eventCursor: database.events.lastSeq() } : {}),
      });
    },

    remove(input: z.input<typeof TriggerIdInput>): { removed: true } {
      const { triggerId } = TriggerIdInput.parse(input);
      const row = get(triggerId);
      db.delete(briefTriggers).where(eq(briefTriggers.id, triggerId)).run();
      database.events.append({
        type: 'trigger.removed',
        subjectType: 'brief_trigger',
        subjectId: triggerId,
        data: { title: row.title },
      });
      return { removed: true };
    },

    /** Adds the brief to the queue now, as if it were due. The schedule stays as it was. */
    runNow(input: z.input<typeof TriggerIdInput>): QueueItem {
      const { triggerId } = TriggerIdInput.parse(input);
      const trigger = get(triggerId);
      const result = fire(trigger, now(), Number.MAX_SAFE_INTEGER);
      if ('why' in result) throw new StruktError('CONFLICT', result.why);
      return result.item;
    },

    /**
     * The engine's look (once a minute): due schedules add their brief once, however many times
     * they were due while the Mac slept, and event triggers read the events since their last look.
     */
    tick(at = now()): TriggerTick {
      const out: TriggerTick = { added: [], skipped: [] };
      const { on, perDay } = deps.settings();
      if (!on) {
        // Off: events that happen meanwhile never fire later, and schedules start over.
        const seq = database.events.lastSeq();
        for (const t of db.select().from(briefTriggers).where(eq(briefTriggers.enabled, true)).all())
          if (t.when.kind === 'event') {
            if (t.eventCursor !== seq) save(t.id, { eventCursor: seq });
          } else if (t.nextRunAt !== null && t.nextRunAt <= at)
            save(t.id, { nextRunAt: nextRun(t.when, at) });
        return out;
      }
      for (const trigger of db.select().from(briefTriggers).where(eq(briefTriggers.enabled, true)).all()) {
        const when = trigger.when;
        if (when.kind !== 'event') {
          if (trigger.nextRunAt === null || trigger.nextRunAt > at) continue;
          const next = nextRun(when, at);
          if (stillWaiting(trigger)) {
            const why = 'The last one it added still waits in the queue.';
            save(trigger.id, { nextRunAt: next, lastSkipped: why });
            out.skipped.push({ triggerId: trigger.id, why });
            continue;
          }
          save(trigger.id, { nextRunAt: next });
          const result = fire({ ...trigger, nextRunAt: next }, at, perDay);
          if ('item' in result) out.added.push({ triggerId: trigger.id, itemId: result.item.id });
          else out.skipped.push({ triggerId: trigger.id, why: result.why });
          continue;
        }
        const events = database.events.list({
          after: trigger.eventCursor,
          types: [EVENT_TYPES[when.event]],
          limit: EVENTS_PER_LOOK,
        });
        if (!events.length) continue;
        // One brief per subject per look: three failing checks on one PR are one event.
        const seen = new Set<string>();
        let current = trigger;
        for (const e of events) {
          const context = eventContext(current, when, e);
          const key = `${e.subjectId ?? e.seq}`;
          if (!context || seen.has(key)) continue;
          seen.add(key);
          const result = fire(current, at, perDay, context);
          if ('item' in result) out.added.push({ triggerId: trigger.id, itemId: result.item.id });
          else out.skipped.push({ triggerId: trigger.id, why: result.why });
          current = get(trigger.id);
        }
        save(trigger.id, { eventCursor: events[events.length - 1]!.seq });
      }
      return out;
    },
  };
}

export type TriggersService = ReturnType<typeof createTriggers>;
