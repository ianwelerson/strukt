/**
 * Editing dashboards by hand (D18.8), without React: the grid's no-overlap rule, new and
 * copied specs, links, undo and redo. Every function returns a spec that still passes
 * `parseDashboardSpec`; an edit that can't keep it valid returns null and changes nothing.
 */
import {
  DASHBOARD_SPEC_VERSION,
  DEFAULT_REFRESH,
  GRID_COLUMNS,
  MAX_WIDGET_HEIGHT,
  SourceLinkSchema,
  SpecLinkSchema,
  safeParseDashboardSpec,
  widgetCatalogEntry,
  type DashboardSpec,
  type DashboardWidget,
} from '@strukt/shared/browser';

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}
const MAX_ROW = 200;

export const overlaps = (a: Box, b: Box) =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/** The narrowest a widget of this kind may be (its catalog size). */
export const minWidth = (w: DashboardWidget) => Math.min(widgetCatalogEntry(w.type).size.minW, GRID_COLUMNS);

/** Keeps a box on the grid: inside 12 columns, 1 to 8 rows tall, never above row 0. */
export function clampBox(box: Box, minW = 1): Box {
  const w = Math.max(minW, Math.min(GRID_COLUMNS, Math.round(box.w)));
  const h = Math.max(1, Math.min(MAX_WIDGET_HEIGHT, Math.round(box.h)));
  const x = Math.max(0, Math.min(GRID_COLUMNS - w, Math.round(box.x)));
  const y = Math.max(0, Math.min(MAX_ROW, Math.round(box.y)));
  return { x, y, w, h };
}

/**
 * Lays widgets out with `fixed` where it was put and every other widget pushed down, just
 * enough to clear what is above it. Nothing overlaps afterwards.
 */
export function settle(widgets: readonly DashboardWidget[], fixedId?: string): DashboardWidget[] {
  const fixed = widgets.find((w) => w.id === fixedId);
  const placed: DashboardWidget[] = fixed ? [fixed] : [];
  const rest = widgets
    .filter((w) => w !== fixed)
    .slice()
    .sort((a, b) => a.y - b.y || a.x - b.x);
  for (const w of rest) {
    let y = w.y;
    for (;;) {
      const hit = placed.filter((p) => overlaps({ ...w, y }, p));
      if (!hit.length) break;
      y = Math.max(...hit.map((p) => p.y + p.h));
    }
    placed.push(y === w.y ? w : ({ ...w, y } as DashboardWidget));
  }
  // Keep the spec's order: it is the reading order in the JSON.
  const byId = new Map(placed.map((w) => [w.id, w]));
  return widgets.map((w) => byId.get(w.id)!);
}

/** Moves the empty rows between widgets out, top to bottom (widgets keep their order). */
export function compact(widgets: readonly DashboardWidget[]): DashboardWidget[] {
  const order = widgets.slice().sort((a, b) => a.y - b.y || a.x - b.x);
  const placed: DashboardWidget[] = [];
  for (const w of order) {
    let y = w.y;
    while (y > 0 && !placed.some((p) => overlaps({ ...w, y: y - 1 }, p))) y--;
    placed.push(y === w.y ? w : ({ ...w, y } as DashboardWidget));
  }
  const byId = new Map(placed.map((w) => [w.id, w]));
  return widgets.map((w) => byId.get(w.id)!);
}

/** The spec when it is still valid, otherwise null. */
function valid(spec: DashboardSpec): DashboardSpec | null {
  const parsed = safeParseDashboardSpec(spec);
  return parsed.success ? parsed.data : null;
}

/** Puts one widget at a new place or size; others make room below it. Null when nothing changes. */
export function placeWidget(spec: DashboardSpec, id: string, to: Partial<Box>): DashboardSpec | null {
  const w = spec.widgets.find((x) => x.id === id);
  if (!w) return null;
  const box = clampBox({ x: to.x ?? w.x, y: to.y ?? w.y, w: to.w ?? w.w, h: to.h ?? w.h }, minWidth(w));
  if (box.x === w.x && box.y === w.y && box.w === w.w && box.h === w.h) return null;
  const moved = spec.widgets.map((x) => (x.id === id ? ({ ...x, ...box } as DashboardWidget) : x));
  return valid({ ...spec, widgets: settle(moved, id) });
}

/** The first free place for a w×h widget, reading left to right, top to bottom. */
export function freeSpot(widgets: readonly Box[], w: number, h: number): { x: number; y: number } {
  const bottom = widgets.reduce((m, b) => Math.max(m, b.y + b.h), 0);
  for (let y = 0; y <= bottom; y++)
    for (let x = 0; x + w <= GRID_COLUMNS; x++)
      if (!widgets.some((b) => overlaps({ x, y, w, h }, b))) return { x, y };
  return { x: 0, y: bottom };
}

// ---------- ids, new and copied specs ----------

/** `Release health` → `release-health`. */
export function slug(text: string): string {
  const s = text
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/g, '');
  return s || 'dashboard';
}

/** `base`, or `base-2`, `base-3`… when it is taken. */
export function uniqueId(base: string, taken: Iterable<string>): string {
  const used = new Set(taken);
  const root = base.slice(0, 44).replace(/-+$/g, '') || 'item';
  if (!used.has(root)) return root;
  for (let i = 2; ; i++) if (!used.has(`${root}-${i}`)) return `${root}-${i}`;
}

/** A blank dashboard: no sources, no widgets. */
export function blankSpec(title: string, taken: Iterable<string>): DashboardSpec {
  return {
    version: DASHBOARD_SPEC_VERSION,
    id: uniqueId(slug(title), taken),
    title: title.trim().slice(0, 80),
    refresh: DEFAULT_REFRESH,
    columns: GRID_COLUMNS,
    vars: {},
    sources: {},
    widgets: [],
  };
}

/** A copy under a new id, titled "… copy". */
export function copySpec(spec: DashboardSpec, taken: Iterable<string>): DashboardSpec {
  const suffix = ' copy';
  return {
    ...structuredClone(spec),
    id: uniqueId(`${spec.id}-copy`, taken),
    title: `${spec.title.slice(0, 80 - suffix.length)}${suffix}`,
  };
}

/**
 * The projects an app dashboard can go to: any when its sources read app-wide servers only,
 * the one project they name, none when they name several.
 */
export function copyTargets(spec: DashboardSpec, projects: { id: string }[]): string[] {
  const named = new Set(
    Object.values(spec.sources)
      .map((s) => s.project)
      .filter((p): p is string => p !== undefined),
  );
  if (named.size > 1) return [];
  return projects.map((p) => p.id).filter((id) => named.size === 0 || named.has(id));
}

/** The servers a dashboard reads, in the order its sources name them. */
export const serversOf = (spec: DashboardSpec) => [
  ...new Set(Object.values(spec.sources).map((s) => s.server)),
];

/** How many widgets read a source (directly, merged or joined). */
export function widgetsUsing(spec: DashboardSpec, sourceId: string): number {
  return spec.widgets.filter((w) => {
    const d = 'data' in w ? w.data : undefined;
    if (!d) return false;
    return (
      d.source === sourceId || d.join?.source === sourceId || !!d.merge?.some((m) => m.source === sourceId)
    );
  }).length;
}

/** Removes sources no widget reads any more. */
export function dropUnusedSources(spec: DashboardSpec): DashboardSpec {
  const sources = Object.fromEntries(
    Object.entries(spec.sources).filter(([id]) => widgetsUsing(spec, id) > 0),
  );
  return Object.keys(sources).length === Object.keys(spec.sources).length ? spec : { ...spec, sources };
}

// ---------- links ----------

/**
 * A stat's link: one literal http or https URL. Returns the problem in plain words, or null
 * when the link is fine (or empty, which means no link).
 */
export function statLinkProblem(value: string): string | null {
  if (!value.trim()) return null;
  const r = SpecLinkSchema.safeParse(value.trim());
  return r.success ? null : 'Use a whole http or https address, like https://example.com/deploys';
}

/**
 * A source's link for each item: a field of the item that holds its URL, or an http(s)
 * template whose scheme and host are fixed (`https://example.com/items/{{id}}`).
 */
export function itemLinkProblem(value: string): string | null {
  const v = value.trim();
  if (!v) return null;
  if (/^[a-z][a-z0-9+.-]*:/i.test(v) && !/^https?:\/\//i.test(v)) return 'Only http and https links open.';
  if (/^https?:\/\/\{\{/i.test(v) || /^https?:\/\/[^/]*\{\{/i.test(v))
    return 'The host must be written out; only the path may use {{fields}}.';
  const r = SourceLinkSchema.safeParse(v);
  return r.success ? null : 'Use a field name like url, or an address like https://example.com/items/{{id}}';
}

// ---------- undo and redo ----------

export interface History {
  past: DashboardSpec[];
  present: DashboardSpec;
  future: DashboardSpec[];
  /** The last change's key: typing in one field replaces its own step instead of adding one. */
  lastKey: string | null;
}
const MAX_STEPS = 100;

export const startHistory = (spec: DashboardSpec): History => ({
  past: [],
  present: spec,
  future: [],
  lastKey: null,
});

/** Adds a step, or replaces the last one when `key` matches it (typing in one field). */
export function record(h: History, next: DashboardSpec, key: string | null = null): History {
  if (next === h.present) return h;
  if (key && key === h.lastKey && h.past.length) return { ...h, present: next, future: [] };
  return { past: [...h.past, h.present].slice(-MAX_STEPS), present: next, future: [], lastKey: key };
}

export function undo(h: History): History {
  const prev = h.past.at(-1);
  if (!prev) return h;
  return { past: h.past.slice(0, -1), present: prev, future: [h.present, ...h.future], lastKey: null };
}

export function redo(h: History): History {
  const next = h.future[0];
  if (!next) return h;
  return { past: [...h.past, h.present], present: next, future: h.future.slice(1), lastKey: null };
}

// ---------- the JSON view ----------

export interface JsonProblem {
  where: string;
  message: string;
}

/** Reads the JSON view's text: the spec, or every problem with where it is. */
export function readSpecText(
  text: string,
  id: string,
): { spec: DashboardSpec; problems: [] } | { spec: null; problems: JsonProblem[] } {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (e) {
    return { spec: null, problems: [{ where: jsonErrorWhere(text, e), message: 'This is not valid JSON.' }] };
  }
  const parsed = safeParseDashboardSpec(value);
  if (!parsed.success)
    return {
      spec: null,
      problems: parsed.error.issues.slice(0, 12).map((i) => ({
        where: i.path.length ? i.path.map(String).join(' › ') : 'The dashboard',
        message: i.message,
      })),
    };
  if (parsed.data.id !== id)
    return {
      spec: null,
      problems: [{ where: 'id', message: `The id names the file. Keep it as ${id}.` }],
    };
  return { spec: parsed.data, problems: [] };
}

/** "Line 4, column 12" from a JSON.parse error, when the engine says where. */
function jsonErrorWhere(text: string, e: unknown): string {
  const msg = e instanceof Error ? e.message : '';
  const lc = /line (\d+) column (\d+)/i.exec(msg);
  if (lc) return `Line ${lc[1]}, column ${lc[2]}`;
  const pos = /position (\d+)/i.exec(msg);
  if (pos) {
    const before = text.slice(0, Number(pos[1]));
    const line = before.split('\n').length;
    const col = before.length - before.lastIndexOf('\n');
    return `Line ${line}, column ${col}`;
  }
  return 'The text';
}
