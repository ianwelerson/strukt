/**
 * One view per piece of data (UF-016). Two widgets show the same data when they read the same
 * calls with the same filter and, after their steps, hold the same rows: two lists of the same
 * items, or the same count, series or reduction drawn twice. Such a pair is refused when a
 * dashboard is proposed, unless the second one says `repeat: true` because you asked to see
 * the data a second way. A comparison (a merge) reads other calls, so it is never a repeat.
 */
import {
  isStaticWidgetKind,
  type DashboardSource,
  type DashboardSpec,
  type DashboardWidget,
  type WidgetData,
} from '@strukt/shared';
import { propFields } from './fieldCheck';
import { stableJson } from './templates';

/** The call a source makes, the same for two sources that make the same call. */
export const callIdOf = (s: DashboardSource) =>
  stableJson({
    server: s.server,
    project: s.project ?? null,
    tool: s.tool ?? null,
    resource: s.resource ?? null,
    args: s.args,
  });

/** Kinds that read one value from their first row, and kinds that show each row as an item. */
const VALUE_KINDS = new Set(['stat', 'progress']);
const ITEM_KINDS = new Set(['list', 'table', 'status', 'timeline']);

const aggregated = (d: WidgetData) =>
  d.bucket !== undefined || d.groupBy !== undefined || d.reduce !== undefined || d.ratio !== undefined;

/** What a widget's data is, as a key: equal keys mean the same data. Null for static widgets. */
export function dataKeyOf(spec: Pick<DashboardSpec, 'sources'>, w: DashboardWidget): string | null {
  if (isStaticWidgetKind(w.type)) return null;
  const d = (w as { data: WidgetData }).data;
  const call = (id: string) => {
    const s = spec.sources[id];
    return s ? callIdOf(s) : `?${id}`;
  };
  const calls = d.merge ? d.merge.map((m) => `${call(m.source)}@${m.time}`).sort() : [call(d.source!)];
  const base = {
    calls,
    join: d.join ? `${call(d.join.source)}:${d.join.on}:${d.join.with ?? ''}` : null,
    filter: d.filter ?? {},
  };
  if (aggregated(d))
    return stableJson({
      ...base,
      shape: 'aggregate',
      groupBy: d.groupBy ?? null,
      // The bucket's field, not its size: per day and per week of the same count are one series.
      bucket: d.bucket?.field ?? null,
      reduce: d.reduce ?? null,
      ratio: d.ratio ?? null,
    });
  if (ITEM_KINDS.has(w.type)) return stableJson({ ...base, shape: 'items' });
  // A stat or progress without steps reads fields of the first row: the same fields are the same value.
  const fields = propFields(w)
    .filter(
      (f) => VALUE_KINDS.has(w.type) || ['value', 'series', 'group.y'].some((p) => f.prop.startsWith(p)),
    )
    .map((f) => f.field)
    .sort();
  return stableJson({ ...base, shape: VALUE_KINDS.has(w.type) ? 'value' : 'series', fields });
}

export interface DuplicateView {
  /** The widget shown first, and the later one that shows the same data. */
  first: string;
  second: string;
  problem: string;
}

/**
 * Pairs of widgets that show the same data. A widget marked `repeat` (you asked for a second
 * view) is left out. With `only`, a pair counts only when one of its widgets is in it (a change
 * isn't held up by repeats the dashboard already had).
 */
export function duplicateViews(spec: DashboardSpec, only?: ReadonlySet<string>): DuplicateView[] {
  const seen = new Map<string, DashboardWidget>();
  const out: DuplicateView[] = [];
  for (const w of spec.widgets) {
    if (w.repeat) continue;
    const key = dataKeyOf(spec, w);
    if (key === null) continue;
    const first = seen.get(key);
    if (!first) {
      seen.set(key, w);
      continue;
    }
    if (only && !only.has(w.id) && !only.has(first.id)) continue;
    out.push({
      first: first.id,
      second: w.id,
      problem: `widgets.${w.id}: shows the same data as ${first.id} (${first.type}). Keep the one view that fits it best: a count as a stat, a series over time as a line, a list as a table. Set repeat: true on ${w.id} only if the user asked to see it twice.`,
    });
  }
  return out;
}
