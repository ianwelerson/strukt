/**
 * Small edits and structural changes to a dashboard (ADR 0032). A committed project dashboard
 * takes a small edit in the main checkout, like any `.strukt/` file you then commit. A
 * structural change goes into a space, on its own branch, so it is reviewed as a PR.
 *
 * Small: the title and description, moving and resizing widgets, and a widget's own words (its
 * label, note, empty line, a section's title, a text widget's markdown). None of these changes
 * a call, a row or what a widget shows.
 *
 * Structural: everything else. A widget added or removed, a widget's component, data or any
 * other prop, a source, the refresh, a var's default and the range and filter bar.
 *
 * A viewer's own range and filter (`dashboard_views`) are never part of the spec, so they are
 * never a change at all.
 */
import { diffDashboards } from './proposals';
import type { DashboardSpec } from './spec';

export type DashboardChangeKind = 'none' | 'small' | 'structural';

/** Props that are only words on the widget: changing them is a small edit. */
export const WORDING_PROPS: ReadonlySet<string> = new Set(['label', 'note', 'empty', 'title', 'markdown']);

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

/** Whether two props differ only in their words. */
function onlyWording(before: Record<string, unknown>, after: Record<string, unknown>): boolean {
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (WORDING_PROPS.has(key)) continue;
    if (stable(before[key]) !== stable(after[key])) return false;
  }
  return true;
}

export interface DashboardChange {
  kind: DashboardChangeKind;
  /** What changed, in plain words, like "adds 2 widgets" or "moves or resizes widgets". */
  what: string[];
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * How big a change from `before` to `after` is. A new dashboard (`before` null) and a deleted
 * one (`after` null) are structural.
 */
export function dashboardChange(before: DashboardSpec | null, after: DashboardSpec | null): DashboardChange {
  if (!before && !after) return { kind: 'none', what: [] };
  if (!before) return { kind: 'structural', what: ['adds this dashboard'] };
  if (!after) return { kind: 'structural', what: ['deletes this dashboard'] };
  const d = diffDashboards(before, after);
  const big: string[] = [];
  const small: string[] = [];
  if (d.added.length) big.push(`adds ${plural(d.added.length, 'widget')}`);
  if (d.removed.length) big.push(`removes ${plural(d.removed.length, 'widget')}`);
  const reshaped = d.changed.filter(
    (c) =>
      c.parts.includes('component') ||
      c.parts.includes('data') ||
      (c.parts.includes('props') &&
        !onlyWording(c.before.props as Record<string, unknown>, c.after.props as Record<string, unknown>)),
  );
  if (reshaped.length)
    big.push(`changes what ${plural(reshaped.length, 'widget')} show${reshaped.length === 1 ? 's' : ''}`);
  const sources = d.sources.added.length + d.sources.removed.length + d.sources.changed.length;
  if (sources) big.push(`changes ${plural(sources, 'source')}`);
  if (d.refresh) big.push(`refreshes every ${d.refresh.after}`);
  if (d.vars.length) big.push(`changes ${plural(d.vars.length, 'default')}`);
  if (d.controls) big.push('changes the range and filter bar');
  if (d.title) small.push(`renames it ${after.title}`);
  if ((before.description ?? '') !== (after.description ?? '')) small.push('changes its description');
  if (d.changed.some((c) => c.parts.includes('place'))) small.push('moves or resizes widgets');
  if (d.changed.some((c) => c.parts.includes('props') && !reshaped.includes(c)))
    small.push('changes widget labels');
  if (big.length) return { kind: 'structural', what: [...big, ...small] };
  if (small.length) return { kind: 'small', what: small };
  return { kind: 'none', what: [] };
}
