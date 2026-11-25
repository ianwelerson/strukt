/**
 * A widget's `data` (spec v1 transforms) over its sources' rows. The whole language, run in
 * this order:
 *
 * 1. rows: the `source`'s, or `merge` of several on one time axis (`time`, `title`, `_source`);
 * 2. `join`: each row gains the fields it lacks from the other source's row with an equal key;
 * 3. `filter`: rows where every field matches (equals, `in`, ranges);
 * 4. grouping, when the data has `bucket`, `groupBy`, `reduce` or `ratio`: one row per group
 *    (all rows are one group without `bucket` or `groupBy`), holding the group's key fields and
 *    its reductions. A bucket's key is its start as an ISO time, in the field named after its
 *    size (`day`, `week`…); buckets run oldest first with empty ones filled in. A group with no
 *    `reduce` or `ratio` is its first row plus `count`;
 * 5. `sort`, then `limit`.
 *
 * A reduction is named by its `as`, else its op (`count`, `sum`…, or `sum_ms` when two share an
 * op); a lone reduction is also `value`, the field stat and progress read by default. Ratios are
 * 0 to 1 (the `ratio` format).
 */
import { ROW_LINK_FIELD, ROW_SOURCE_FIELD, type DashboardRow, type WidgetData } from '@strukt/shared';
import { fieldOf, MAX_SOURCE_ROWS } from './read';

type Row = Record<string, unknown>;
type Reduce = Exclude<NonNullable<WidgetData['reduce']>, readonly unknown[]>;
type Bucket = NonNullable<WidgetData['bucket']>;

/** Buckets are filled in for each group only up to this many groups (the series a chart draws, twice). */
const FILL_GROUPS = 8;

/** A widget's rows may not go past this; more is cut and marked truncated. */
export const MAX_WIDGET_ROWS = MAX_SOURCE_ROWS;

/** A number from a value, or null (strings like "12.5" count). */
export function num(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && value.trim() !== '') {
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

/** Epoch ms from an ISO date or epoch ms (small numbers are read as seconds). */
export function toTime(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value < 1e11 ? value * 1000 : value;
  if (typeof value === 'string' && value.trim()) {
    if (/^\d+(\.\d+)?$/.test(value.trim())) return toTime(Number(value));
    const t = Date.parse(value);
    return Number.isNaN(t) ? null : t;
  }
  return null;
}

// ---------- filter ----------

type Condition = NonNullable<WidgetData['filter']>[string];

function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof b === 'number') return num(a) === b;
  if (typeof b === 'boolean') return a === String(b);
  if (typeof b === 'string' && (typeof a === 'number' || typeof a === 'boolean')) return String(a) === b;
  return false;
}

function matches(value: unknown, cond: Condition): boolean {
  if (cond === null || typeof cond !== 'object') return same(value, cond);
  if ('in' in cond) return cond.in.some((c) => same(value, c));
  const n = num(value) ?? toTime(value);
  if (n === null) return false;
  const r = cond as { gt?: number; gte?: number; lt?: number; lte?: number };
  return (
    (r.gt === undefined || n > r.gt) &&
    (r.gte === undefined || n >= r.gte) &&
    (r.lt === undefined || n < r.lt) &&
    (r.lte === undefined || n <= r.lte)
  );
}

export function filterRows(rows: readonly Row[], filter: NonNullable<WidgetData['filter']>): Row[] {
  const conds = Object.entries(filter);
  return rows.filter((row) => conds.every(([field, cond]) => matches(fieldOf(row, field), cond)));
}

// ---------- reduce ----------

const nums = (rows: readonly Row[], field: string | undefined) =>
  field === undefined ? [] : rows.map((r) => num(fieldOf(r, field))).filter((n): n is number => n !== null);

export function reduceRows(rows: readonly Row[], reduce: Reduce): unknown {
  if (reduce === 'count') return rows.length;
  const { op, field } = reduce;
  switch (op) {
    case 'count':
      return field === undefined
        ? rows.length
        : rows.filter((r) => {
            const v = fieldOf(r, field);
            return v !== undefined && v !== null && v !== '';
          }).length;
    case 'sum':
      return nums(rows, field).reduce((a, b) => a + b, 0);
    case 'avg': {
      const v = nums(rows, field);
      return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null;
    }
    case 'min': {
      const v = nums(rows, field);
      return v.length ? Math.min(...v) : null;
    }
    case 'max': {
      const v = nums(rows, field);
      return v.length ? Math.max(...v) : null;
    }
    case 'median': {
      const v = nums(rows, field).sort((a, b) => a - b);
      if (!v.length) return null;
      const mid = Math.floor(v.length / 2);
      return v.length % 2 ? v[mid]! : (v[mid - 1]! + v[mid]!) / 2;
    }
    // The first and the last row in the order the source gave them.
    case 'first':
      return field === undefined || !rows.length ? null : (fieldOf(rows[0], field) ?? null);
    case 'latest':
      return field === undefined || !rows.length ? null : (fieldOf(rows[rows.length - 1], field) ?? null);
  }
}

/** The output names of a list of reductions. */
export function reduceNames(list: readonly Reduce[]): string[] {
  const base = (r: Reduce) => (r === 'count' ? 'count' : (r.as ?? r.op));
  const counts = new Map<string, number>();
  for (const r of list) counts.set(base(r), (counts.get(base(r)) ?? 0) + 1);
  return list.map((r) => {
    const name = base(r);
    if (r === 'count' || r.as || (counts.get(name) ?? 0) < 2 || !r.field) return name;
    return `${name}_${r.field.replace(/\./g, '_')}`;
  });
}

// ---------- buckets ----------

/** The start of the bucket holding `t`, in this Mac's local time. Weeks start on Monday. */
export function bucketStart(t: number, by: Bucket['by']): number {
  const d = new Date(t);
  if (by === 'hour') {
    d.setMinutes(0, 0, 0);
    return d.getTime();
  }
  d.setHours(0, 0, 0, 0);
  if (by === 'week') d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  if (by === 'month') d.setDate(1);
  return d.getTime();
}

function nextBucket(t: number, by: Bucket['by']): number {
  const d = new Date(t);
  if (by === 'hour') d.setHours(d.getHours() + 1);
  else if (by === 'day') d.setDate(d.getDate() + 1);
  else if (by === 'week') d.setDate(d.getDate() + 7);
  else d.setMonth(d.getMonth() + 1);
  return bucketStart(d.getTime(), by);
}

// ---------- grouping ----------

interface Group {
  key: Row;
  rows: Row[];
  time?: number;
}

function summarize(group: Group, data: WidgetData): Row {
  const list = data.reduce === undefined ? [] : Array.isArray(data.reduce) ? data.reduce : [data.reduce];
  if (list.length === 0 && !data.ratio)
    return { ...(group.rows[0] ?? {}), ...group.key, count: group.rows.length };
  const out: Row = { ...group.key };
  const names = reduceNames(list);
  list.forEach((r, i) => {
    out[names[i]!] = reduceRows(group.rows, r);
  });
  if (list.length === 1 && !(list[0] !== 'count' && list[0]!.as) && !('value' in out))
    out.value = out[names[0]!];
  if (data.ratio) {
    const of = num(reduceRows(group.rows, data.ratio.of));
    const to = num(reduceRows(group.rows, data.ratio.to));
    out[data.ratio.as] = of === null || to === null || to === 0 ? null : of / to;
  }
  return out;
}

function groupRows(rows: readonly Row[], data: WidgetData): Row[] {
  const bucket = data.bucket;
  const groups = new Map<string, Group>();
  for (const row of rows) {
    const key: Row = {};
    let time: number | undefined;
    if (bucket) {
      const t = toTime(fieldOf(row, bucket.field));
      if (t === null) continue;
      time = bucketStart(t, bucket.by);
      key[bucket.by] = new Date(time).toISOString();
    }
    if (data.groupBy) {
      const v = fieldOf(row, data.groupBy);
      key[data.groupBy] = v === undefined ? null : v;
    }
    const id = JSON.stringify([time ?? null, data.groupBy ? key[data.groupBy] : null]);
    let g = groups.get(id);
    if (!g) groups.set(id, (g = { key, rows: [], ...(time !== undefined ? { time } : {}) }));
    g.rows.push(row);
  }
  let list = [...groups.values()];
  if (!bucket && !data.groupBy) list = [{ key: {}, rows: [...rows] }];
  if (bucket) {
    // Fill the empty buckets between the first and the last, so a quiet day shows as zero.
    // With a group field (one series per value, like _source after a merge) each group gets
    // every bucket, so a quiet day is zero on every line instead of a gap. Only for a few groups.
    const groupKeys = data.groupBy
      ? [...new Map(list.map((g) => [JSON.stringify(g.key[data.groupBy!]), g.key[data.groupBy!]])).values()]
      : [undefined];
    if (list.length > 0 && groupKeys.length <= FILL_GROUPS) {
      const times = list.map((g) => g.time!);
      const last = Math.max(...times);
      const have = new Set(
        list.map((g) => JSON.stringify([g.time, data.groupBy ? g.key[data.groupBy] : null])),
      );
      for (
        let t = Math.min(...times), n = 0;
        t <= last && n < MAX_WIDGET_ROWS;
        t = nextBucket(t, bucket.by), n++
      )
        for (const k of groupKeys)
          if (!have.has(JSON.stringify([t, data.groupBy ? k : null])))
            list.push({
              key: {
                [bucket.by]: new Date(t).toISOString(),
                ...(data.groupBy ? { [data.groupBy]: k ?? null } : {}),
              },
              rows: [],
              time: t,
            });
    }
    const order = new Map(groupKeys.map((k, i) => [JSON.stringify(k), i]));
    list.sort(
      (a, b) =>
        a.time! - b.time! ||
        (data.groupBy
          ? (order.get(JSON.stringify(a.key[data.groupBy])) ?? 0) -
            (order.get(JSON.stringify(b.key[data.groupBy])) ?? 0)
          : 0),
    );
  }
  return list.map((g) => summarize(g, data));
}

// ---------- the pipeline ----------

export interface TransformOutput {
  rows: DashboardRow[];
  truncated: boolean;
}

/** The rows each source has, by source id. */
export type SourceRows = Readonly<Record<string, readonly DashboardRow[]>>;

function startRows(data: WidgetData, sources: SourceRows): Row[] {
  if (!data.merge) return [...(sources[data.source!] ?? [])].map((r) => ({ ...r }));
  const merged: Row[] = [];
  for (const m of data.merge)
    for (const r of sources[m.source] ?? []) {
      const time = fieldOf(r, m.time);
      const row: Row = { ...r, time, [ROW_SOURCE_FIELD]: m.as ?? m.source };
      if (m.title) row.title = fieldOf(r, m.title);
      merged.push(row);
    }
  return merged
    .map((row, i) => ({ row, i, t: toTime(row.time) }))
    .sort((a, b) => (a.t ?? Infinity) - (b.t ?? Infinity) || a.i - b.i)
    .map((x) => x.row);
}

function joinRows(rows: Row[], join: NonNullable<WidgetData['join']>, sources: SourceRows): Row[] {
  const index = new Map<string, DashboardRow>();
  for (const other of sources[join.source] ?? []) {
    const k = fieldOf(other, join.with ?? join.on);
    if (k === undefined || k === null) continue;
    const key = String(k);
    if (!index.has(key)) index.set(key, other);
  }
  return rows.map((row) => {
    const k = fieldOf(row, join.on);
    const other = k === undefined || k === null ? undefined : index.get(String(k));
    if (!other) return row;
    const out = { ...row };
    for (const [f, v] of Object.entries(other))
      if (!(f in out) && f !== ROW_SOURCE_FIELD && f !== ROW_LINK_FIELD) out[f] = v;
    return out;
  });
}

function compare(a: unknown, b: unknown): number {
  if (a === undefined || a === null) return b === undefined || b === null ? 0 : 1;
  if (b === undefined || b === null) return -1;
  const na = num(a);
  const nb = num(b);
  if (na !== null && nb !== null) return na - nb;
  const ta = typeof a === 'string' ? toTime(a) : null;
  const tb = typeof b === 'string' ? toTime(b) : null;
  if (ta !== null && tb !== null) return ta - tb;
  return String(a).localeCompare(String(b));
}

export function sortRows(rows: readonly Row[], sort: NonNullable<WidgetData['sort']>): Row[] {
  const dir = sort.dir === 'asc' ? 1 : -1;
  return rows
    .map((row, i) => ({ row, i }))
    .sort((x, y) => {
      const a = fieldOf(x.row, sort.field);
      const b = fieldOf(y.row, sort.field);
      // Missing values stay last either way.
      const missingA = a === undefined || a === null;
      const missingB = b === undefined || b === null;
      if (missingA || missingB) return missingA === missingB ? x.i - y.i : missingA ? 1 : -1;
      return compare(a, b) * dir || x.i - y.i;
    })
    .map((x) => x.row);
}

/** The ids of the sources a widget's data reads. */
export function sourcesOf(data: WidgetData): string[] {
  const ids = [data.source, ...(data.merge ?? []).map((m) => m.source), data.join?.source];
  return [...new Set(ids.filter((s): s is string => s !== undefined))];
}

/** Runs a widget's data over its sources' rows. */
export function transform(data: WidgetData, sources: SourceRows): TransformOutput {
  let rows = startRows(data, sources);
  if (data.join) rows = joinRows(rows, data.join, sources);
  if (data.filter) rows = filterRows(rows, data.filter);
  if (data.bucket || data.groupBy || data.reduce !== undefined || data.ratio) rows = groupRows(rows, data);
  if (data.sort) rows = sortRows(rows, data.sort);
  if (data.limit !== undefined) rows = rows.slice(0, data.limit);
  return { rows: rows.slice(0, MAX_WIDGET_ROWS), truncated: rows.length > MAX_WIDGET_ROWS };
}
