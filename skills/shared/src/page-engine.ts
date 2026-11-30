/**
 * Strukt's dashboard engine for a browser page: a source's result becomes rows, and a widget's
 * sources become its `WidgetResult`, by the same core code the Mac app and Orca run (read rules,
 * renames and links, transforms, var binding, templates). What differs is only where results come
 * from (the viewer's connectors, through the page) and where kept history lives.
 *
 * Nothing here touches the DOM or the network, so tests run it in Node against the core.
 */
import { MODEL_READ_MAX_ROWS, modelReadPrompt, rowsFromModel } from '@strukt/core/dashboards/modelRead';
import {
  MAX_SOURCE_ROWS,
  readResult,
  shapeRows,
  type RawResult,
  type ReadOutcome,
} from '@strukt/core/dashboards/read';
import { expandArgs, type TemplateEnv } from '@strukt/core/dashboards/templates';
import { sourcesOf, transform } from '@strukt/core/dashboards/transforms';
import {
  bindDataVars,
  isStaticWidgetKind,
  refreshMs,
  ROW_AT_FIELD,
  type DashboardRow,
  type DashboardSource,
  type DashboardSpec,
  type DashboardWidget,
  type SourceProblem,
  type WidgetData,
  type WidgetResult,
} from '@strukt/shared';

/** A source refreshed longer ago than its interval plus this is shown as not current. */
export const STALE_GRACE_MS = 60_000;

/** What a page knows about one source between refreshes. */
export interface SourceState {
  /** The last good rows, kept history included. Null before the first good result. */
  rows: DashboardRow[] | null;
  truncated: boolean;
  /** When the rows were fetched (the cache's `storedAt` for a cached result), epoch ms. */
  at: number | null;
  /** Why the rows aren't current, with one fix. */
  problem: SourceProblem | null;
  intervalMs: number;
}

export const emptySource = (intervalMs: number): SourceState => ({
  rows: null,
  truncated: false,
  at: null,
  problem: null,
  intervalMs,
});

/** How often a source refreshes: its own refresh, else the dashboard's. */
export const intervalOf = (spec: Pick<DashboardSpec, 'refresh'>, source: Pick<DashboardSource, 'refresh'>) =>
  refreshMs(source.refresh ?? spec.refresh);

/** The start of the hour: time templates are filled per hour, so a watched call keeps one identity. */
export const hourOf = (t: number) => t - (t % 3_600_000);

/** A source's arguments for a refresh: templates filled with the hour, the vars and the project's env. */
export function argsOf(
  source: DashboardSource,
  ctx: {
    now: number;
    vars: Readonly<Record<string, string | number | boolean>>;
    env?: Readonly<Record<string, TemplateEnv>>;
  },
): Record<string, unknown> {
  const env = ctx.env;
  return expandArgs(source.args ?? {}, {
    now: hourOf(ctx.now),
    vars: ctx.vars,
    ...(env ? { env: (name: string) => env[name.toLowerCase()] ?? null } : {}),
  }) as Record<string, unknown>;
}

/** A tool call's result as the core reads it: its text parts joined, and its structured content. */
export function rawOf(result: {
  content?: readonly { type: string; text?: unknown }[];
  structuredContent?: unknown;
}): RawResult {
  const text = (result.content ?? [])
    .filter((c) => c.type === 'text' && typeof c.text === 'string')
    .map((c) => c.text as string)
    .join('\n');
  return result.structuredContent !== undefined && result.structuredContent !== null
    ? { text, structured: result.structuredContent }
    : { text };
}

export type RowsOutcome =
  { ok: true; rows: DashboardRow[]; truncated: boolean } | { ok: false; error: string };

/**
 * A result as a source's rows: the read rule, then the renames and the link. A `text-pattern`
 * source passes the outcome its worker gave (the read itself stays synchronous).
 */
export function rowsOfResult(source: DashboardSource, raw: RawResult, pattern?: ReadOutcome): RowsOutcome {
  if (source.read.from === 'model') return { ok: false, error: 'This source reads its result with AI.' };
  const what = source.tool ?? source.resource ?? 'The source';
  const read = readResult(source.read, raw, what, pattern ? () => pattern : undefined);
  if (!read.ok) return read;
  return { ok: true, rows: shapeRows(source, read.rows), truncated: read.truncated };
}

/** What a model reading asks, for a page's own model call: the core's prompt, schema and words. */
export function modelRequest(source: DashboardSource, raw: RawResult) {
  const fields = source.read.from === 'model' ? source.read.fields : [];
  return {
    fields,
    ...modelReadPrompt({ fields, result: raw, what: source.tool ?? source.resource ?? 'source' }),
  };
}

/** A model's answer as a source's rows, kept to the named scalar fields, then renamed and linked. */
export function rowsOfModel(source: DashboardSource, answer: string): RowsOutcome {
  const fields = source.read.from === 'model' ? source.read.fields : [];
  try {
    const out = rowsFromModel(answer, fields);
    return { ok: true, rows: shapeRows(source, out.rows), truncated: out.truncated };
  } catch (error) {
    return { ok: false, error: (error as Error).message };
  }
}

export { MODEL_READ_MAX_ROWS };

/** One kept refresh of a `keep` source. */
export interface KeptRefresh {
  at: number;
  rows: DashboardRow[];
}

/** Days in a `keep` value (`30d`) as ms. */
export const keepMs = (keep: string) => Number(keep.slice(0, -1)) * 86_400_000;

/**
 * Adds one refresh to a `keep` source's history, each row stamped with when it was fetched, and
 * drops refreshes older than the keep window. One refresh per `at`.
 */
export function addKept(
  history: readonly KeptRefresh[],
  rows: readonly DashboardRow[],
  at: number,
  keep: string,
): KeptRefresh[] {
  const stamp = new Date(at).toISOString();
  const next = history.filter((h) => h.at !== at && h.at > at - keepMs(keep));
  next.push({ at, rows: rows.map((r) => ({ ...r, [ROW_AT_FIELD]: stamp })) });
  return next.sort((a, b) => a.at - b.at);
}

/** Every kept row, oldest first, at most the rows a source keeps. */
export function keptRows(history: readonly KeptRefresh[]): { rows: DashboardRow[]; truncated: boolean } {
  const rows = history.flatMap((h) => h.rows);
  return { rows: rows.slice(-MAX_SOURCE_ROWS), truncated: rows.length > MAX_SOURCE_ROWS };
}

/**
 * A widget's rows and states from its sources, as the engine's `widgetResult` works them out: the
 * oldest fetch time, not current when a source is late or failed, the first problem, and the
 * transform over the sources' rows with filter vars bound. A widget whose sources never gave rows
 * shows nothing (a count over nothing would read as a real 0).
 */
export function widgetResultOf(
  data: WidgetData,
  sources: Readonly<Record<string, SourceState | undefined>>,
  vars: Readonly<Record<string, string | number | boolean>>,
  now: number,
): WidgetResult {
  const used = sourcesOf(data).filter((id) => sources[id]);
  const sourceRows: Record<string, readonly DashboardRow[]> = {};
  let updatedAt: number | undefined;
  let stale = false;
  let truncated = false;
  let problem: SourceProblem | undefined;
  let fetched = false;
  for (const id of used) {
    const s = sources[id]!;
    sourceRows[id] = s.rows ?? [];
    truncated ||= s.truncated;
    if (s.rows && s.at !== null) {
      fetched = true;
      updatedAt = updatedAt === undefined ? s.at : Math.min(updatedAt, s.at);
      if (now - s.at > s.intervalMs + STALE_GRACE_MS) stale = true;
    }
    if (s.problem && !problem) problem = s.problem;
    if (s.problem && s.rows) stale = true;
  }
  let out: { rows: DashboardRow[]; truncated: boolean };
  let error = problem?.reason;
  try {
    out = fetched ? transform(bindDataVars(data, vars), sourceRows) : { rows: [], truncated: false };
  } catch {
    out = { rows: [], truncated: false };
    if (!error) {
      error = 'This widget’s data could not be worked out.';
      problem = { kind: 'invalid_response', reason: error, fix: 'refresh', fixLabel: 'Refresh' };
    }
  }
  return {
    rows: out.rows,
    ...(updatedAt !== undefined ? { updatedAt } : {}),
    ...(stale ? { stale: true } : {}),
    ...(error ? { error } : {}),
    ...(problem ? { problem } : {}),
    ...(truncated || out.truncated ? { truncated: true } : {}),
  };
}

/** Every data widget's result, by widget id. */
export function resultsOf(
  spec: { widgets: readonly { id: string; type: DashboardWidget['type'] }[] },
  sources: Readonly<Record<string, SourceState | undefined>>,
  vars: Readonly<Record<string, string | number | boolean>>,
  now: number,
): Record<string, WidgetResult> {
  const out: Record<string, WidgetResult> = {};
  for (const w of spec.widgets) {
    if (isStaticWidgetKind(w.type)) continue;
    out[w.id] = widgetResultOf((w as unknown as { data: WidgetData }).data, sources, vars, now);
  }
  return out;
}
