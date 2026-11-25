import {
  and,
  desc,
  eq,
  inArray,
  ne,
  spaces,
  SPACE_MODES,
  SPACE_STATUSES,
  type Database,
  type Space,
  type SpaceKind,
  type SpaceStatus,
} from '@strukt/db';
import type { SettingsService } from './settings';
import { spaceTimeline, SpaceTimelineInput } from './spaces/timeline';
import { AUTONOMY_LEVELS, DEFAULT_AUTONOMY, newId, StruktError } from '@strukt/shared';
import { z } from 'zod';

type SpaceMode = (typeof SPACE_MODES)[number];

/** Statuses that keep the engine (and the daemon) busy. */
export const ACTIVE_SPACE_STATUSES = ['setting_up', 'working', 'waiting'] as const satisfies SpaceStatus[];
/**
 * Spaces doing work right now: setting up, or working (a turn holds a work slot). A space only
 * waiting for you (idle after a turn, in review, paused) is not among them (D17.5).
 */
export const RUNNING_SPACE_STATUSES = ['setting_up', 'working'] as const satisfies SpaceStatus[];

export const ListSpacesInput = z
  .object({
    projectId: z.string().optional(),
    status: z.array(z.enum(SPACE_STATUSES)).optional(),
    /** Archived spaces are left out unless asked for. */
    includeArchived: z.boolean().default(false),
  })
  .default({ includeArchived: false });

export const CreateSpaceInput = z.object({
  projectId: z.string().min(1),
  environmentId: z.string().optional(),
  title: z.string().min(1).max(200),
  branch: z.string().min(1),
  base: z.string().min(1),
  status: z.enum(SPACE_STATUSES).default('new'),
  /** The space's folder, once its worktree exists. */
  worktreePath: z.string().min(1).optional(),
  /** Main view; the `spaces.defaultMode` setting when left out. */
  mode: z.enum(SPACE_MODES).optional(),
  /** Approval level (ADR 0058); the `spaces.autonomy` setting when left out. */
  autonomy: z.enum(AUTONOMY_LEVELS).optional(),
});

export const SetSpaceModeInput = z.object({ spaceId: z.string().min(1), mode: z.enum(SPACE_MODES) });
/** Priority on or off for one space (ADR 0038). */
export const SetSpacePriorityInput = z.object({ spaceId: z.string().min(1), priority: z.boolean() });
export const SetSpaceAutonomyInput = z
  .object({ spaceId: z.string().min(1), autonomy: z.enum(AUTONOMY_LEVELS) })
  .strict();
export type CreateSpaceInput = z.input<typeof CreateSpaceInput>;

/** The longest status line kept (D34.2): it fits a sidebar row and the switcher. */
export const STATUS_LINE_MAX = 80;

/** A status line as kept: one line, single spaces, cut to the limit. Empty clears it. */
export function cleanStatusLine(text: string): string | null {
  const one = text
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!one) return null;
  return one.length > STATUS_LINE_MAX ? `${one.slice(0, STATUS_LINE_MAX - 1).trimEnd()}…` : one;
}

export const SetStatusLineInput = z
  .object({
    spaceId: z.string().min(1),
    /** The line; empty clears it. Longer text is cut to 80 characters. */
    text: z.string().max(2000),
  })
  .strict();

export function createSpaces(database: Database, settings?: SettingsService) {
  const { db } = database;

  function get(id: string): Space {
    const row = db.select().from(spaces).where(eq(spaces.id, id)).get();
    if (!row) throw new StruktError('NOT_FOUND', `No space with id ${id}.`);
    return row;
  }

  /** A new space's mode: AI when the project's editor is off (ADR 0035), else asked or default. */
  function modeFor(projectId: string, asked: SpaceMode | undefined): SpaceMode {
    const s = settings?.get({ projectId });
    if (s?.['editor.mode'] === 'off') return 'ai';
    return asked ?? s?.['spaces.defaultMode'] ?? 'editor';
  }

  return {
    /** What happened to a space, newest first, in plain words (the space Overview). */
    timeline(input: z.input<typeof SpaceTimelineInput>) {
      get(SpaceTimelineInput.parse(input).spaceId);
      return spaceTimeline(database.events, input);
    },

    list(input: z.input<typeof ListSpacesInput> = {}): Space[] {
      const filter = ListSpacesInput.parse(input);
      const where = [];
      if (filter.projectId) where.push(eq(spaces.projectId, filter.projectId));
      if (filter.status?.length) where.push(inArray(spaces.status, filter.status));
      else if (!filter.includeArchived) where.push(ne(spaces.status, 'archived'));
      return db
        .select()
        .from(spaces)
        .where(and(...where))
        .orderBy(desc(spaces.updatedAt))
        .all();
    },

    get,

    /** Records a space. Worktrees, ports and agents are set up by later deliveries. */
    create(input: CreateSpaceInput): Space {
      const data = CreateSpaceInput.parse(input);
      return database.transaction(() => {
        const space = db
          .insert(spaces)
          .values({
            id: newId('spc'),
            ...data,
            environmentId: data.environmentId ?? null,
            worktreePath: data.worktreePath ?? null,
            mode: modeFor(data.projectId, data.mode),
            autonomy:
              data.autonomy ??
              settings?.get({ projectId: data.projectId })['spaces.autonomy'] ??
              DEFAULT_AUTONOMY,
          })
          .returning()
          .get();
        database.events.append({
          type: 'space.created',
          subjectType: 'space',
          subjectId: space.id,
          data: { title: space.title, projectId: space.projectId },
        });
        return space;
      });
    },

    /** Editor or AI as this space's main view. Remembered per space. */
    setMode(input: z.input<typeof SetSpaceModeInput>): Space {
      const { spaceId, mode } = SetSpaceModeInput.parse(input);
      if (mode === 'editor' && settings?.get({ spaceId })['editor.mode'] === 'off')
        throw new StruktError('CONFLICT', 'The editor is off for this project. Turn it on in its settings.');
      return database.transaction(() => {
        get(spaceId);
        const space = db
          .update(spaces)
          .set({ mode, updatedAt: Date.now() })
          .where(eq(spaces.id, spaceId))
          .returning()
          .get()!;
        database.events.append({
          type: 'space.mode_changed',
          subjectType: 'space',
          subjectId: spaceId,
          data: { mode },
        });
        return space;
      });
    },

    /**
     * Priority (ADR 0038): the space takes a free work slot before other spaces and the queue,
     * and under memory pressure it is the last to be paused or stopped. It doesn't move the space
     * in the list, so its activity time stays as it was.
     */
    setPriority(input: z.input<typeof SetSpacePriorityInput>): Space {
      const { spaceId, priority } = SetSpacePriorityInput.parse(input);
      return database.transaction(() => {
        const before = get(spaceId);
        if (before.priority === priority) return before;
        const space = db.update(spaces).set({ priority }).where(eq(spaces.id, spaceId)).returning().get()!;
        database.events.append({
          type: 'space.priority_changed',
          subjectType: 'space',
          subjectId: spaceId,
          data: { priority, title: space.title },
        });
        return space;
      });
    },

    /**
     * The space's approval level (ADR 0058): what its agent runs without asking. The guard reads
     * it at each call, so a change counts from the agent's next command. Only you change it.
     */
    setAutonomy(input: z.input<typeof SetSpaceAutonomyInput>): Space {
      const { spaceId, autonomy } = SetSpaceAutonomyInput.parse(input);
      return database.transaction(() => {
        const before = get(spaceId);
        if (before.autonomy === autonomy) return before;
        const space = db.update(spaces).set({ autonomy }).where(eq(spaces.id, spaceId)).returning().get()!;
        database.events.append({
          type: 'space.autonomy_changed',
          subjectType: 'space',
          subjectId: spaceId,
          data: { from: before.autonomy, to: autonomy, title: space.title },
        });
        return space;
      });
    },

    /**
     * The space's status line (D34.2): one short line on where the work stands, set by its agent
     * through `set_status_line` or by you. It doesn't move the space in the list.
     */
    setStatusLine(input: z.input<typeof SetStatusLineInput>, by: 'agent' | 'you' = 'you'): Space {
      const { spaceId, text } = SetStatusLineInput.parse(input);
      const line = cleanStatusLine(text);
      return database.transaction(() => {
        const before = get(spaceId);
        if (before.statusLine === line && (line === null || before.statusLineBy === by)) return before;
        const space = db
          .update(spaces)
          .set({ statusLine: line, statusLineAt: line ? Date.now() : null, statusLineBy: line ? by : null })
          .where(eq(spaces.id, spaceId))
          .returning()
          .get()!;
        database.events.append({
          type: 'space.status_line_changed',
          subjectType: 'space',
          subjectId: spaceId,
          data: { text: line, by },
        });
        return space;
      });
    },

    /**
     * The space's internal kind (ADR 0044). Not shown or chosen: `config` marks the repo's config
     * space, where its `.strukt/` changes collect.
     */
    setKind(id: string, kind: SpaceKind): Space {
      return database.transaction(() => {
        const before = get(id);
        if (before.kind === kind) return before;
        const space = db.update(spaces).set({ kind }).where(eq(spaces.id, id)).returning().get()!;
        database.events.append({
          type: 'space.kind_changed',
          subjectType: 'space',
          subjectId: id,
          data: { from: before.kind, to: kind },
        });
        return space;
      });
    },

    /** Records the model a space's agent uses, so the next chapter starts with it. */
    setModel(id: string, model: string, effort: string | null): void {
      db.update(spaces).set({ model, effort, updatedAt: Date.now() }).where(eq(spaces.id, id)).run();
    },

    setStatus(id: string, status: SpaceStatus, reason?: string): Space {
      return database.transaction(() => {
        const before = get(id);
        const space = db
          .update(spaces)
          .set({ status, updatedAt: Date.now() })
          .where(eq(spaces.id, id))
          .returning()
          .get()!;
        database.events.append({
          type: 'space.status_changed',
          subjectType: 'space',
          subjectId: id,
          data: { from: before.status, to: status, ...(reason ? { reason } : {}) },
        });
        return space;
      });
    },

    /**
     * When the daemon stops (cleanly, or found after a crash) nothing can still be working,
     * so working spaces become paused. Returns the ids it paused.
     */
    pauseWorking(reason: 'daemon_stopped' | 'daemon_stopped_unexpectedly'): string[] {
      return database.transaction(() => {
        const paused = db
          .update(spaces)
          .set({ status: 'paused', updatedAt: Date.now() })
          .where(eq(spaces.status, 'working'))
          .returning({ id: spaces.id })
          .all()
          .map((r) => r.id);
        for (const id of paused) {
          database.events.append({
            type: 'space.status_changed',
            subjectType: 'space',
            subjectId: id,
            data: { from: 'working', to: 'paused', reason },
          });
        }
        return paused;
      });
    },

    countActive(): number {
      return db
        .select({ id: spaces.id })
        .from(spaces)
        .where(inArray(spaces.status, [...ACTIVE_SPACE_STATUSES]))
        .all().length;
    },

    /** Spaces setting up or working now, for the quit question (D17.5). */
    countRunning(): number {
      return db
        .select({ id: spaces.id })
        .from(spaces)
        .where(inArray(spaces.status, [...RUNNING_SPACE_STATUSES]))
        .all().length;
    },
  };
}
export type SpacesService = ReturnType<typeof createSpaces>;
