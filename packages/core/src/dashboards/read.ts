/**
 * Reading a tool's result into rows (spec v1 `read`), then each source's renames and links.
 * No model runs here: the engine reads `model` sources with its model reader (ADR 0017).
 */
import {
  ROW_LINK_FIELD,
  safeLink,
  type DashboardRow,
  type DashboardSource,
  type ReadRule,
} from '@strukt/shared';

/** The most rows a source keeps from one refresh. */
export const MAX_SOURCE_ROWS = 1000;
/** Text longer than this is cut before it is read. */
export const MAX_TEXT_CHARS = 1_000_000;
/** A pattern that takes longer than this over a result is stopped. */
export const PATTERN_TIMEOUT_MS = 250;

/** What a tool call or resource read gave back. */
export interface RawResult {
  /** The text parts, joined with newlines. */
  text: string;
  /** `structuredContent`, when the tool gives it. */
  structured?: unknown;
}

export type ReadOutcome =
  { ok: true; rows: Record<string, unknown>[]; truncated: boolean } | { ok: false; error: string };

/** A problem reading a result, in plain words (shown on the widget). */
const fail = (error: string): ReadOutcome => ({ ok: false, error });

/** Reads a field, or a dotted path, from a row. */
export function fieldOf(row: unknown, path: string | undefined): unknown {
  if (!path) return undefined;
  let cur: unknown = row;
  for (const key of path.split('.')) {
    if (cur === null || typeof cur !== 'object' || Array.isArray(cur)) return undefined;
    if (!Object.hasOwn(cur, key)) return undefined;
    cur = (cur as Record<string, unknown>)[key];
  }
  return cur;
}

/** The JSONPath subset of spec v1: `$`, `.name`, `[*]`, `[0]`. Returns every value it reaches. */
export function selectPath(value: unknown, path: string): unknown[] {
  const steps = path.slice(1).match(/\.[A-Za-z_][\w-]*|\[\*\]|\[\d{1,4}\]/g) ?? [];
  let current: unknown[] = [value];
  let spread = false;
  for (const step of steps) {
    const next: unknown[] = [];
    for (const v of current) {
      if (step === '[*]') {
        spread = true;
        if (Array.isArray(v)) next.push(...v);
      } else if (step.startsWith('[')) {
        const i = Number(step.slice(1, -1));
        if (Array.isArray(v) && i < v.length) next.push(v[i]);
      } else {
        const key = step.slice(1);
        if (v && typeof v === 'object' && !Array.isArray(v) && Object.hasOwn(v, key))
          next.push((v as Record<string, unknown>)[key]);
      }
    }
    current = next;
  }
  // `$.items` reaching an array means its items; `$.items[*]` already spread them.
  if (!spread && current.length === 1 && Array.isArray(current[0])) return current[0] as unknown[];
  return current;
}

const asRow = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' && !Array.isArray(v) ? { ...(v as Record<string, unknown>) } : { value: v };

const ISO_TIME = /^\d{4}-\d{2}-\d{2}([T ]|$)/;

/** A field every row holds as an ISO time, when the rows have one: the first such field. */
function timeField(rows: Record<string, unknown>[]): string | null {
  const probe = rows.slice(0, 50);
  for (const key of Object.keys(probe[0] ?? {}))
    if (
      probe.every(
        (r) => typeof r[key] === 'string' && ISO_TIME.test(r[key]) && !Number.isNaN(Date.parse(r[key])),
      )
    )
      return key;
  return null;
}

/**
 * At most `MAX_SOURCE_ROWS` rows. When there are more and the rows have a time field, the
 * latest ones are kept, in the order the result gave them; otherwise the first ones.
 */
export function keepLatest(rows: Record<string, unknown>[]): {
  rows: Record<string, unknown>[];
  truncated: boolean;
} {
  if (rows.length <= MAX_SOURCE_ROWS) return { rows, truncated: false };
  const field = timeField(rows);
  if (!field) return { rows: rows.slice(0, MAX_SOURCE_ROWS), truncated: true };
  const keep = new Set(
    rows
      .map((r, i) => ({ i, t: Date.parse(r[field] as string) }))
      .sort((a, b) => b.t - a.t || a.i - b.i)
      .slice(0, MAX_SOURCE_ROWS)
      .map((x) => x.i),
  );
  return { rows: rows.filter((_r, i) => keep.has(i)), truncated: true };
}

function rowsAt(value: unknown, path: string): ReadOutcome {
  const found = selectPath(value, path);
  if (found.length === 0 && path !== '$') return fail(`The result has nothing at ${path}.`);
  return { ok: true, ...keepLatest(found.filter((v) => v !== undefined).map(asRow)) };
}

/** Parses JSON from the text: all of it, or else the first text part that parses. */
function parseText(text: string): { ok: true; value: unknown } | { ok: false } {
  const tries = [text, ...text.split('\n\n')];
  for (const t of tries) {
    const trimmed = t.trim();
    if (!trimmed) continue;
    try {
      return { ok: true, value: JSON.parse(trimmed) };
    } catch {
      // try the next part
    }
  }
  return { ok: false };
}

/**
 * Runs a named-group pattern over a result's text, multiline, with a time cap: each match is a row
 * of its groups, at most `max` rows. Node runs it in a `vm` context (`vmPatternRunner` in
 * ./pattern), a browser page in a Web Worker it can stop. Either way the matches go through
 * `patternRows`, so both read alike.
 */
export type PatternRunner = (text: string, pattern: string) => ReadOutcome;

/** The JavaScript a runner evaluates over `text`, `pattern` and `max`, filling `out` and `more`. */
export const PATTERN_SOURCE = `
  out = [];
  more = false;
  for (const m of text.matchAll(new RegExp(pattern, 'gmu'))) {
    if (m[0] === '' ) continue;
    if (out.length >= max) { more = true; break; }
    out.push(Object.assign({}, m.groups));
  }
`;

/** The runner's words when the pattern is stopped or can't run. */
export const PATTERN_TIMEOUT_TEXT = 'The pattern took too long over the result.';
export const PATTERN_FAILED_TEXT = 'The pattern could not run over the result.';

/** A runner's matches as rows of strings, or the reason there are none. */
export function patternRows(out: unknown, more: unknown): ReadOutcome {
  const rows = (JSON.parse(JSON.stringify(out ?? [])) as Record<string, unknown>[]).map((r) =>
    Object.fromEntries(Object.entries(r).filter(([, v]) => v !== undefined && v !== null)),
  );
  if (rows.length === 0) return fail('The result no longer matches the pattern.');
  return { ok: true, rows, truncated: more === true };
}

/**
 * Reads a result by the source's rule. A `text-pattern` rule needs a runner: Node passes
 * `vmPatternRunner`, a page its worker's outcome.
 */
export function readResult(
  rule: ReadRule,
  result: RawResult,
  what: string,
  runPattern?: PatternRunner,
): ReadOutcome {
  switch (rule.from) {
    case 'structured':
      if (result.structured === undefined || result.structured === null)
        return fail(`${what} returned no structured result.`);
      return rowsAt(result.structured, rule.path);
    case 'text-json': {
      const parsed = parseText(result.text.slice(0, MAX_TEXT_CHARS));
      if (!parsed.ok) return fail(`${what} didn't return JSON.`);
      return rowsAt(parsed.value, rule.path);
    }
    case 'text-pattern':
      if (!runPattern)
        return fail('This source reads its result with a pattern, which needs a pattern runner.');
      return runPattern(result.text.slice(0, MAX_TEXT_CHARS), rule.pattern);
    case 'model':
      return fail('This source reads its result with AI, which only the dashboard engine does.');
  }
}

/** Fills a link template (`https://example.com/items/{{id}}`) from a row; null when a field is missing. */
function fillLink(template: string, row: Record<string, unknown>): string | null {
  let missing = false;
  const url = template.replace(/\{\{\s*([^{}]*?)\s*\}\}/g, (_m, ref: string) => {
    const v = fieldOf(row, ref);
    if (v === undefined || v === null || v === '' || typeof v === 'object') {
      missing = true;
      return '';
    }
    return encodeURIComponent(String(v));
  });
  return missing ? null : url;
}

/** The item's link: a field holding a URL, or a template; only http(s) URLs are kept. */
export function linkOf(link: string, row: Record<string, unknown>): string | null {
  if (/^https?:\/\//.test(link)) return safeLink(fillLink(link, row));
  return safeLink(fieldOf(row, link));
}

/** Applies a source's renames (`{ at: 'createdAt' }`, keeping the other fields) and its link. */
export function shapeRows(source: DashboardSource, rows: Record<string, unknown>[]): DashboardRow[] {
  return rows.map((raw) => {
    const row: Record<string, unknown> = { ...raw };
    for (const [to, from] of Object.entries(source.fields ?? {})) row[to] = fieldOf(raw, from);
    // A link field in the data never passes through unchecked.
    delete row[ROW_LINK_FIELD];
    const link = source.link ? linkOf(source.link, row) : null;
    if (link) row[ROW_LINK_FIELD] = link;
    return row;
  });
}
