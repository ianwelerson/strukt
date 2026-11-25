import { z } from 'zod';
import {
  DashboardSpecSchema,
  WidgetSchema,
  type DashboardSource,
  type DashboardSpec,
  type DashboardWidget,
} from './spec';
import type { SampledField } from './fields';
import type { DashboardRow, WidgetResult } from './widgets';

/**
 * Building and changing dashboards with AI (D18.7): what the builder's proposals look like,
 * how they are checked, and how a change reads as a diff of widgets. Browser-safe: the cards in
 * the chat use the same types and the same diff.
 */

/** Zod issues as short lines the agent can act on: `widgets.2.props.value: Required`. */
export function issueLines(error: z.ZodError, prefix = ''): string[] {
  return error.issues.map((i) => {
    const path = [prefix, ...i.path.map(String)].filter(Boolean).join('.');
    return path ? `${path}: ${i.message}` : i.message;
  });
}

const Loose = z.record(z.string(), z.unknown());
const Id = z.string().regex(/^[a-z0-9][a-z0-9-]{0,47}$/, 'Use lowercase letters, digits and dashes');

/** A change to a dashboard, as the agent proposes it: widgets added, removed or replaced. */
export const DashboardChangeOpsSchema = z.strictObject({
  title: z.string().trim().min(1).max(80).optional().describe('A new title.'),
  description: z.string().trim().min(1).max(300).optional(),
  refresh: z.string().max(8).optional().describe('A new refresh for the whole dashboard, like 15m.'),
  vars: z
    .record(z.string().max(48), z.union([z.string().max(200), z.number(), z.boolean()]).nullable())
    .default({})
    .describe(
      'Vars to set or add by name (a range default like "24h", a filter default), or null to remove one.',
    ),
  controls: z
    .array(Loose)
    .max(4)
    .optional()
    .describe('The whole range and filter bar, replacing the one there: each control bound to a var.'),
  add: z
    .array(Loose)
    .max(48)
    .default([])
    .describe('Widgets to add, each a whole widget as in a spec (id, type, x, y, w, h, data, props).'),
  remove: z.array(Id).max(48).default([]).describe('Ids of widgets to remove.'),
  change: z
    .array(Loose)
    .max(48)
    .default([])
    .describe('Widgets to replace: each a whole widget whose id is already on the dashboard.'),
  sources: z
    .record(Id, Loose.nullable())
    .default({})
    .describe('Sources to add or replace by id (a whole source), or null to remove one.'),
});
export type DashboardChangeOps = z.output<typeof DashboardChangeOpsSchema>;

export type ChangeOutcome = { ok: true; spec: DashboardSpec } | { ok: false; errors: string[] };

/**
 * Applies a change to a spec: every added or replaced widget is checked on its own first (so
 * the errors name the widget), then the whole spec. Nothing is saved.
 */
export function applyDashboardChange(
  before: DashboardSpec,
  ops: Omit<DashboardChangeOps, 'vars'> & { vars?: DashboardChangeOps['vars'] },
): ChangeOutcome {
  const errors: string[] = [];
  const ids = new Set(before.widgets.map((w) => w.id));
  const widgets = new Map<string, unknown>(before.widgets.map((w) => [w.id, w]));
  for (const id of ops.remove) {
    if (!ids.has(id)) errors.push(`remove: there is no widget called ${id}`);
    widgets.delete(id);
  }
  const check = (raw: Record<string, unknown>, op: 'add' | 'change', i: number) => {
    const name = typeof raw.id === 'string' ? `${op}.${i} (${raw.id})` : `${op}.${i}`;
    const parsed = WidgetSchema.safeParse(raw);
    if (!parsed.success) {
      errors.push(...issueLines(parsed.error, name));
      return null;
    }
    return parsed.data as DashboardWidget;
  };
  ops.add.forEach((raw, i) => {
    const w = check(raw, 'add', i);
    if (!w) return;
    if (widgets.has(w.id)) errors.push(`add.${i}: a widget called ${w.id} is already there; use change`);
    else widgets.set(w.id, w);
  });
  ops.change.forEach((raw, i) => {
    const w = check(raw, 'change', i);
    if (!w) return;
    if (!ids.has(w.id)) errors.push(`change.${i}: there is no widget called ${w.id}; use add`);
    else if (ops.remove.includes(w.id)) errors.push(`change.${i}: ${w.id} is also removed`);
    else widgets.set(w.id, w);
  });
  const sources: Record<string, unknown> = { ...before.sources };
  for (const [id, source] of Object.entries(ops.sources)) {
    if (source === null) {
      if (!(id in sources)) errors.push(`sources.${id}: there is no source called ${id}`);
      delete sources[id];
    } else sources[id] = source;
  }
  const vars: Record<string, unknown> = { ...before.vars };
  for (const [name, value] of Object.entries(ops.vars ?? {})) {
    if (value === null) {
      if (!(name in vars)) errors.push(`vars.${name}: there is no var called ${name}`);
      delete vars[name];
    } else vars[name] = value;
  }
  if (errors.length) return { ok: false, errors };
  const next = {
    ...before,
    vars,
    ...(ops.controls ? { controls: ops.controls } : {}),
    ...(ops.title ? { title: ops.title } : {}),
    ...(ops.description ? { description: ops.description } : {}),
    ...(ops.refresh ? { refresh: ops.refresh } : {}),
    sources,
    widgets: [...widgets.values()],
  };
  const parsed = DashboardSpecSchema.safeParse(next);
  if (!parsed.success) return { ok: false, errors: issueLines(parsed.error) };
  return { ok: true, spec: parsed.data as DashboardSpec };
}

// ---------- the diff ----------

const stable = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value && typeof value === 'object')
    return `{${Object.keys(value)
      .sort()
      .filter((k) => (value as Record<string, unknown>)[k] !== undefined)
      .map((k) => `${JSON.stringify(k)}:${stable((value as Record<string, unknown>)[k])}`)
      .join(',')}}`;
  return JSON.stringify(value ?? null);
};

/** What differs between two versions of a widget, in the words a card shows. */
export type WidgetChangePart = 'component' | 'place' | 'data' | 'props';

export interface DashboardDiff {
  added: DashboardWidget[];
  removed: DashboardWidget[];
  changed: { before: DashboardWidget; after: DashboardWidget; parts: WidgetChangePart[] }[];
  sources: { added: string[]; removed: string[]; changed: string[] };
  title: { before: string; after: string } | null;
  refresh: { before: string; after: string } | null;
  /** Vars whose default changed, was added or removed (null on the side it's missing). */
  vars: { name: string; before: unknown; after: unknown }[];
  /** The range and filter bar changed. */
  controls: boolean;
}

export function diffDashboards(before: DashboardSpec, after: DashboardSpec): DashboardDiff {
  const old = new Map(before.widgets.map((w) => [w.id, w]));
  const now = new Map(after.widgets.map((w) => [w.id, w]));
  const changed: DashboardDiff['changed'] = [];
  for (const w of after.widgets) {
    const b = old.get(w.id);
    if (!b) continue;
    const parts: WidgetChangePart[] = [];
    if (b.type !== w.type) parts.push('component');
    if (b.x !== w.x || b.y !== w.y || b.w !== w.w || b.h !== w.h) parts.push('place');
    const data = (x: DashboardWidget) => (x as { data?: unknown }).data;
    if (stable(data(b)) !== stable(data(w))) parts.push('data');
    if (stable(b.props) !== stable(w.props)) parts.push('props');
    if (parts.length) changed.push({ before: b, after: w, parts });
  }
  const srcIds = (s: DashboardSpec) => Object.keys(s.sources);
  return {
    added: after.widgets.filter((w) => !old.has(w.id)),
    removed: before.widgets.filter((w) => !now.has(w.id)),
    changed,
    sources: {
      added: srcIds(after).filter((id) => !(id in before.sources)),
      removed: srcIds(before).filter((id) => !(id in after.sources)),
      changed: srcIds(after).filter(
        (id) => id in before.sources && stable(before.sources[id]) !== stable(after.sources[id]),
      ),
    },
    title: before.title !== after.title ? { before: before.title, after: after.title } : null,
    refresh: before.refresh !== after.refresh ? { before: before.refresh, after: after.refresh } : null,
    vars: [...new Set([...Object.keys(before.vars), ...Object.keys(after.vars)])]
      .filter((k) => stable(before.vars[k]) !== stable(after.vars[k]))
      .map((name) => ({ name, before: before.vars[name] ?? null, after: after.vars[name] ?? null })),
    controls: stable(before.controls ?? []) !== stable(after.controls ?? []),
  };
}

export const isEmptyDiff = (d: DashboardDiff) =>
  !d.added.length &&
  !d.removed.length &&
  !d.changed.length &&
  !d.sources.added.length &&
  !d.sources.removed.length &&
  !d.sources.changed.length &&
  !d.title &&
  !d.refresh &&
  !d.vars.length &&
  !d.controls;

// ---------- what a card shows ----------

/** One source of a proposal, as a plan card lists it: the exact call and what it sampled. */
export interface PlannedCall {
  id: string;
  server: string;
  tool: string | null;
  resource: string | null;
  args: DashboardSource['args'];
  read: DashboardSource['read'];
  link: string | null;
  /** How often the daemon makes this call, in ms. */
  intervalMs: number;
  callsPerHour: number;
  /** The first rows of the one sample run (read-only call). */
  rows: DashboardRow[];
  /** How many rows the sample had in all. */
  total: number;
  /** Each field of the sampled rows with its path and type (left out when nothing was sampled). */
  fields?: SampledField[];
  /**
   * Its tool isn't marked read-only by its server and its name reads like a lookup: it was not
   * sampled, and it refreshes only after you allow the exact call on the dashboard.
   */
  asksFirst?: true;
}

/** A proposed dashboard, checked and sampled once, for the Dashboard plan card. */
export interface DashboardPlanPreview {
  /** The project, or null for an app dashboard (Home). */
  projectId: string | null;
  spec: DashboardSpec;
  calls: PlannedCall[];
  /** Each data widget's rows, worked out from the samples. */
  results: Record<string, WidgetResult>;
  /** Calls per hour after identical calls are merged, as the daemon makes them. */
  callsPerHour: number;
  /** When the samples were taken. */
  sampledAt: number;
}

/** A proposed change, checked and sampled, for the change card: the diff and the result. */
export interface DashboardChangePreview extends DashboardPlanPreview {
  dashboardId: string;
  before: DashboardSpec;
  diff: DashboardDiff;
}

/** What building or changing a dashboard did once you confirmed it. */
export interface DashboardBuilt {
  /** The project, or null for an app dashboard (Home), saved in Strukt's data folder. */
  projectId: string | null;
  dashboardId: string;
  title: string;
  /** The file, relative to `.strukt/` (a project's) or to Strukt's data folder (the app's). */
  path: string;
  /** The sources the daemon may now refresh. */
  approved: string[];
  refused: { source: string; reason: string }[];
  /** Sources whose tool isn't marked read-only: they wait for you to allow the exact call. */
  waiting?: string[];
  /**
   * A structural change to a committed project dashboard went into this space instead of the
   * main checkout (ADR 0032). Its calls are confirmed once the change is merged and pulled.
   */
  space?: { id: string; title: string; branch: string; reused: boolean };
}
