/**
 * The zod-free part of the dashboard spec: its limits, the widget kinds, the row fields the engine
 * fills in and the helpers that bind vars. spec.ts and widgets.ts re-export all of it, so code
 * imports it from there as before. A page that never parses a spec (a published dashboard) can
 * import only this file and leave zod out.
 */
import type { DashboardControl, DashboardSpec } from './spec';

export const DASHBOARD_SPEC_VERSION = 1;
export const GRID_COLUMNS = 12;
export const MAX_WIDGET_HEIGHT = 8;
export const MAX_SOURCES = 12;
export const MAX_WIDGETS = 48;
/** The default refresh, and the fastest any source may refresh. */
export const DEFAULT_REFRESH = '5m';
export const MIN_REFRESH_MS = 60_000;
export const MAX_REFRESH_MS = 24 * 60 * 60_000;

export function refreshMs(value: string): number {
  const m = /^(\d+)(m|h)$/.exec(value);
  if (!m) return NaN;
  return Number(m[1]) * (m[2] === 'h' ? 3_600_000 : 60_000);
}

export const WIDGET_KINDS = [
  'stat',
  'line',
  'bar',
  'sparkline',
  'table',
  'list',
  'status',
  'progress',
  'timeline',
  'text',
  'section',
] as const;
export type WidgetKind = (typeof WIDGET_KINDS)[number];

/** Kinds that draw only what the spec says; they take no `data`. */
export const STATIC_WIDGET_KINDS = ['text', 'section'] as const satisfies readonly WidgetKind[];
export const isStaticWidgetKind = (kind: WidgetKind) =>
  (STATIC_WIDGET_KINDS as readonly WidgetKind[]).includes(kind);

/**
 * Row fields the engine fills in: the item's link (from the source's `link`), its source id
 * (merged rows), and for sources that `keep` their values, when the refresh fetched it.
 */
export const ROW_LINK_FIELD = '_link';
export const ROW_SOURCE_FIELD = '_source';
export const ROW_AT_FIELD = '_at';

/** At most four series: the theme has four series colors, and color follows the series. */
export const MAX_SERIES = 4;

/** A filter value bound to a var: `"{{var.status}}"`. An empty value keeps every row. */
export const VAR_REF = /^\{\{\s*var\.([A-Za-z_][\w-]{0,47})\s*\}\}$/;

/** A span like `7d` in ms. */
export function durationMs(value: string): number {
  const m = /^(\d+)([mhdw])$/.exec(value);
  if (!m) return NaN;
  return Number(m[1]) * { m: 60_000, h: 3_600_000, d: 86_400_000, w: 7 * 86_400_000 }[m[2] as 'm'];
}

/** True when a value is one a control offers for its var. */
export function controlAllows(control: DashboardControl, value: unknown): boolean {
  if (typeof value !== 'string') return false;
  if (control.kind === 'range') return control.options.includes(value);
  return value === '' || control.options.some((o) => o.value === value);
}

/**
 * The vars a dashboard runs with for one viewer: the spec's defaults, with the viewer's choices
 * for vars a control offers, when the control still offers them.
 */
export function effectiveVars(
  spec: Pick<DashboardSpec, 'vars' | 'controls'>,
  chosen: Readonly<Record<string, unknown>> | null | undefined,
): Record<string, string | number | boolean> {
  const out = { ...spec.vars };
  for (const c of spec.controls ?? [])
    if (chosen && Object.hasOwn(chosen, c.var) && controlAllows(c, chosen[c.var]))
      out[c.var] = chosen[c.var] as string;
  return out;
}

/** A widget's data with filter values bound to vars filled in; an empty value drops that filter. */
export function bindDataVars<D extends { filter?: Record<string, unknown> }>(
  data: D,
  vars: Readonly<Record<string, string | number | boolean>>,
): D {
  if (!data.filter) return data;
  let changed = false;
  const filter: Record<string, unknown> = {};
  for (const [field, cond] of Object.entries(data.filter)) {
    const ref = typeof cond === 'string' ? VAR_REF.exec(cond) : null;
    if (!ref) {
      filter[field] = cond;
      continue;
    }
    changed = true;
    const value = vars[ref[1]!];
    if (value === undefined || value === '') continue;
    filter[field] = value;
  }
  if (!changed) return data;
  const { filter: _old, ...rest } = data;
  return (Object.keys(filter).length ? { ...rest, filter } : rest) as D;
}
