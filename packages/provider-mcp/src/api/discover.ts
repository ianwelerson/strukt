import { sampledFields, type DashboardRow, type SampledField } from '@strukt/shared';

/**
 * What an API source returns, from one sample (ADR 0028, D18.7 step 1): where its rows are, each
 * field's path and type, and a few rows. Nothing is saved. The fields come only from the sample,
 * so a dashboard never charts a field the API doesn't send. When there is nothing to chart, it
 * says why.
 */
export interface ApiDiscovery {
  /** The path to read rows at, like `$.data.items`, for a source's `read.path`. */
  rowsAt: string | null;
  /** How the rows are read: `structured` for JSON. */
  read: 'structured' | null;
  /** How many rows the sample had there. */
  total: number;
  fields: SampledField[];
  /** The first rows, with the sign-in already taken out. */
  rows: DashboardRow[];
  /** Fields that hold numbers: what a stat, a line or a bar can show. */
  metrics: string[];
  /** Fields that hold a few text values or times: what to group or plot by. */
  dimensions: string[];
  /** Null when it can chart; else why not, in plain words. */
  nothing: string | null;
  /** More pages were there than the source reads. */
  more: boolean;
}

const SAMPLE = 20;
const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** Every list of objects in a body, with its path, the biggest first. Depth 4 at most. */
function listsIn(value: unknown, path = '$', depth = 0, out: { path: string; list: unknown[] }[] = []) {
  if (Array.isArray(value)) {
    if (value.some(isObj)) out.push({ path, list: value });
    return out;
  }
  if (!isObj(value) || depth >= 4) return out;
  for (const [k, v] of Object.entries(value)) {
    if (!/^[A-Za-z_][\w-]*$/.test(k)) continue;
    listsIn(v, `${path}.${k}`, depth + 1, out);
  }
  return out;
}

/** The rows of a body: the biggest list of objects in it, or the body itself as one row. */
export function discoverRows(structured: unknown, text: string, more = false): ApiDiscovery {
  const empty = (nothing: string): ApiDiscovery => ({
    rowsAt: null,
    read: null,
    total: 0,
    fields: [],
    rows: [],
    metrics: [],
    dimensions: [],
    nothing,
    more,
  });
  if (structured === undefined)
    return empty(
      text.trim()
        ? "Nothing to chart: it didn't return JSON. Strukt reads JSON from API sources."
        : 'Nothing to chart: it returned an empty body.',
    );
  let rowsAt = '$';
  let rows: unknown[];
  const lists = listsIn(structured).sort((a, b) => b.list.length - a.list.length);
  if (lists.length) {
    rowsAt = lists[0]!.path;
    rows = lists[0]!.list.filter(isObj);
  } else if (Array.isArray(structured)) {
    // A list of plain values, or an empty list.
    if (!structured.length)
      return {
        ...empty('Nothing to chart yet: it returned an empty list.'),
        rowsAt: '$',
        read: 'structured',
      };
    rows = structured.map((value) => ({ value }));
  } else if (isObj(structured)) {
    const emptyList = Object.entries(structured).find(([, v]) => Array.isArray(v) && v.length === 0);
    if (emptyList && !Object.values(structured).some((v) => typeof v === 'number'))
      return {
        ...empty(`Nothing to chart yet: ${emptyList[0]} is an empty list.`),
        rowsAt: `$.${emptyList[0]}`,
        read: 'structured',
      };
    rows = [structured];
  } else {
    rows = [{ value: structured }];
  }
  const sample = rows.slice(0, 200) as DashboardRow[];
  const fields = sampledFields(sample);
  const metrics = fields.filter((f) => f.type === 'number').map((f) => f.path);
  const dimensions = fields
    .filter((f) => f.type === 'time' || (f.type === 'string' && f.values?.length) || f.type === 'boolean')
    .map((f) => f.path);
  const nothing = !fields.length
    ? 'Nothing to chart: its rows have no fields Strukt can read.'
    : !metrics.length && !dimensions.length && rows.length < 2
      ? 'Nothing to chart: it has no numbers, and only one row of text. A list or a table can still show it.'
      : null;
  return {
    rowsAt,
    read: 'structured',
    total: rows.length,
    fields,
    rows: sample.slice(0, SAMPLE),
    metrics,
    dimensions,
    nothing,
    more,
  };
}
