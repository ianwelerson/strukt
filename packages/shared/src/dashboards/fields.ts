import type { DashboardRow } from './widgets';

/**
 * The fields of sampled rows, each with its path and type (D18.7, step 1 of building with AI):
 * what the builder shows and the agent reads before it proposes a widget. Browser-safe.
 */

export type SampledFieldType = 'number' | 'string' | 'time' | 'url' | 'boolean' | 'list' | 'object' | 'empty';

export interface SampledField {
  /** `status`, or a dotted path into the row like `meta.branch`. */
  path: string;
  type: SampledFieldType;
  /** How many of the sampled rows have a value there. */
  rows: number;
  /** The values seen, for a text field with only a few of them (states, kinds). */
  values?: string[];
}

/** At most this many fields are described per source. */
export const MAX_SAMPLED_FIELDS = 40;
/** A text field with this many distinct values or fewer lists them. */
const FEW_VALUES = 8;
const MAX_DEPTH = 3;

const ISO_TIME = /^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$/;

function typeOf(value: unknown): SampledFieldType {
  if (value === null || value === undefined || value === '') return 'empty';
  if (typeof value === 'number') return 'number';
  if (typeof value === 'boolean') return 'boolean';
  if (Array.isArray(value)) return 'list';
  if (typeof value === 'object') return 'object';
  const s = String(value).trim();
  if (ISO_TIME.test(s) && !Number.isNaN(Date.parse(s))) return 'time';
  if (/^https?:\/\/\S+$/.test(s)) return 'url';
  return 'string';
}

/** Every path in a row: its own fields, and the fields of nested objects as dotted paths. */
function walk(value: Record<string, unknown>, prefix: string, depth: number, out: Map<string, unknown[]>) {
  for (const [key, v] of Object.entries(value)) {
    if (!/^[A-Za-z_][\w-]*$/.test(key)) continue;
    const path = prefix ? `${prefix}.${key}` : key;
    if (v && typeof v === 'object' && !Array.isArray(v) && depth < MAX_DEPTH) {
      walk(v as Record<string, unknown>, path, depth + 1, out);
      continue;
    }
    const list = out.get(path) ?? [];
    list.push(v);
    out.set(path, list);
  }
}

/** The fields of sampled rows with their path and type, most common first. */
export function sampledFields(rows: readonly DashboardRow[]): SampledField[] {
  const seen = new Map<string, unknown[]>();
  for (const row of rows) walk(row as Record<string, unknown>, '', 0, seen);
  const out: SampledField[] = [];
  for (const [path, values] of seen) {
    const present = values.filter((v) => typeOf(v) !== 'empty');
    const counts = new Map<SampledFieldType, number>();
    for (const v of present) counts.set(typeOf(v), (counts.get(typeOf(v)) ?? 0) + 1);
    const type = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 'empty';
    const field: SampledField = { path, type, rows: present.length };
    if (type === 'string') {
      const distinct = [...new Set(present.map((v) => String(v)))];
      if (distinct.length <= FEW_VALUES && present.length > distinct.length) field.values = distinct.sort();
    }
    out.push(field);
  }
  return out.sort((a, b) => b.rows - a.rows).slice(0, MAX_SAMPLED_FIELDS);
}

/** True when at least one row has a value at the path (a dotted path reads into nested objects). */
export function rowsHaveField(rows: readonly DashboardRow[], path: string): boolean {
  return rows.some((row) => {
    let cur: unknown = row;
    for (const key of path.split('.')) {
      if (cur === null || typeof cur !== 'object' || Array.isArray(cur) || !Object.hasOwn(cur, key))
        return false;
      cur = (cur as Record<string, unknown>)[key];
    }
    return cur !== undefined;
  });
}
