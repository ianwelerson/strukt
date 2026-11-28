/**
 * What a server can show on a dashboard (UF-015, UF-016, UF-017). The builder looks at every
 * tool a server lists, groups the read tools by what they read (monitors, incidents, on-call,
 * status pages…), samples the ones that need no arguments, and suggests one view for each piece
 * of data: a count as a stat, a series over time as a line, things with a state as a status
 * list, events as a list, amounts by category as bars, the rest as a table. Across the data it
 * also suggests a few comparisons that make sense: problems against work (incidents vs issues
 * opened), changes against problems (deploys vs incidents), one source's opened vs closed, and
 * one source split by its state (emails sent vs bounced). Everything here is pure: the builder
 * makes the calls.
 */
import {
  looksLikeLookup,
  MAX_SERIES,
  sampledFields,
  type DashboardRow,
  type DashboardSource,
  type DashboardWidgetInput,
  type ReadRule,
  type SampledField,
} from '@strukt/shared';
import type { McpToolInfo } from './engine';
import { readResult, type RawResult } from './read';

// ---------- tools ----------

/**
 * How the survey treats a tool:
 * - `sample`: marked read-only and needs no arguments, so it is sampled now;
 * - `needs-args`: marked read-only but needs arguments (an id, a query), sampled only with them;
 * - `asks-first`: not marked either way and named like a lookup; refreshes after the user allows it;
 * - `reference`: help or documentation, not data;
 * - `skip`: can change things, or isn't marked and doesn't read like a lookup. Never on a dashboard.
 */
export type ToolUse = 'sample' | 'needs-args' | 'asks-first' | 'reference' | 'skip';

const REFERENCE = /(^|_|-)(help|docs?|documentation|schema|guide|examples?)$|^(help|documentation)/i;

/** The names of the arguments a tool requires. */
export function requiredArgs(tool: McpToolInfo): string[] {
  const schema = tool.inputSchema as
    { required?: unknown; properties?: Record<string, { default?: unknown }> } | undefined;
  const req = Array.isArray(schema?.required)
    ? (schema.required as unknown[]).filter((r) => typeof r === 'string')
    : [];
  return (req as string[]).filter((r) => schema?.properties?.[r]?.default === undefined);
}

export function toolUse(tool: McpToolInfo): ToolUse {
  const a = tool.annotations ?? {};
  if (a.destructiveHint === true) return 'skip';
  if (REFERENCE.test(tool.name)) return 'reference';
  if (a.readOnlyHint === true) return requiredArgs(tool).length ? 'needs-args' : 'sample';
  return looksLikeLookup(tool.name) ? 'asks-first' : 'skip';
}

const VERBS = new Set([
  'get',
  'list',
  'search',
  'find',
  'fetch',
  'read',
  'query',
  'show',
  'describe',
  'view',
  'lookup',
  'retrieve',
  'all',
]);
const words = (name: string) =>
  name
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
const singular = (w: string) => (/(ss|us)$/.test(w) ? w : w.replace(/ies$/, 'y').replace(/s$/, ''));

/**
 * What a tool reads, in its own words, for naming a chart: `list_deploys` → Deploys,
 * `daily_metrics` → Daily metrics, `error_budget` → Error budget. Unlike the topic it keeps every
 * word and never makes one plural or singular.
 */
export function phraseOf(name: string): string {
  const ws = words(name);
  const nouns = ws.length > 1 && VERBS.has(ws[0]!) && !/^(help|docs?)$/.test(ws[1]!) ? ws.slice(1) : ws;
  const s = nouns.join(' ') || name;
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/**
 * The thing a tool reads, from its name: `list_monitors`, `monitor_availability` → monitor;
 * `status_page_reports`, `status_pages` → status page; `on_call_events` → on call.
 */
export function topicsOf(names: readonly string[]): Record<string, string> {
  const nouns = new Map(
    names.map((n) => {
      const ws = words(n);
      // A leading verb is dropped only when a noun follows it: `list_issues`, but `query_help` stays.
      return [
        n,
        (ws.length > 1 && VERBS.has(ws[0]!) && !/^(help|docs?)$/.test(ws[1]!) ? ws.slice(1) : ws).map(
          singular,
        ),
      ];
    }),
  );
  const pairs = new Map<string, number>();
  for (const ws of nouns.values())
    if (ws.length >= 2) pairs.set(ws.slice(0, 2).join(' '), (pairs.get(ws.slice(0, 2).join(' ')) ?? 0) + 1);
  const out: Record<string, string> = {};
  for (const [name, ws] of nouns) {
    const two = ws.slice(0, 2).join(' ');
    out[name] = ws.length >= 2 && ((pairs.get(two) ?? 0) >= 2 || ws[0]!.length <= 3) ? two : (ws[0] ?? name);
  }
  return out;
}

// ---------- reading a sample ----------

/**
 * Rows from a sampled result without knowing its shape: the structured content, else JSON in
 * the text, then the biggest list of objects inside it when the top level is one object.
 * Null when neither reads (plain text needs a pattern, which the agent writes).
 */
export function rowsFromRaw(raw: RawResult, what: string): { read: ReadRule; rows: DashboardRow[] } | null {
  const tries: ReadRule[] = [];
  if (raw.structured !== undefined && raw.structured !== null) tries.push({ from: 'structured', path: '$' });
  tries.push({ from: 'text-json', path: '$' });
  for (const rule of tries) {
    const out = readResult(rule, raw, what);
    if (!out.ok) continue;
    let rows = out.rows as DashboardRow[];
    let read = rule;
    if (rows.length === 1) {
      // One object: the rows are its biggest list of objects, when it has one.
      const lists = Object.entries(rows[0]!)
        .filter(
          ([k, v]) =>
            /^[A-Za-z_][\w-]*$/.test(k) &&
            Array.isArray(v) &&
            v.length > 0 &&
            v.every((x) => x && typeof x === 'object' && !Array.isArray(x)),
        )
        .sort((a, b) => (b[1] as unknown[]).length - (a[1] as unknown[]).length);
      if (lists[0]) {
        read = { ...rule, path: `$.${lists[0][0]}[*]` } as ReadRule;
        rows = lists[0][1] as DashboardRow[];
      }
    }
    return { read, rows };
  }
  return null;
}

// ---------- one view per piece of data ----------

export interface SuggestedView {
  /** What the widget shows, in plain words. */
  label: string;
  /** Why this view fits the data. */
  why: string;
  widget: Omit<DashboardWidgetInput, 'id' | 'x' | 'y'>;
}

const TIME_FIRST = /(created|opened|started|start|triggered|reported|sent|occurred|timestamp|time|date|at)$/i;
const CLOSED_TIME =
  /^(completed|closed|resolved|ended|finished|merged|canceled|cancelled|acknowledged)(_?at|_?on|_?date|_?time)?$/i;
const STATE = /(^|_|\.)(status|state|health|condition|result|outcome|severity|priority)$/i;
const NAME = /(^|_|\.)(name|title|summary|subject|url|identifier|key|hostname|host|pronounceable_name)$/i;
const PERCENT = /(uptime|availability|percent|pct|ratio|rate)$/i;

const byName = (fields: SampledField[], re: RegExp) =>
  fields.find((f) => re.test(f.path.split('.').pop() ?? f.path));
const leaf = (path: string) => path.split('.').pop() ?? path;
const nice = (s: string) => {
  const t = words(s).join(' ');
  return t ? t[0]!.toUpperCase() + t.slice(1) : s;
};

/** The time field events are counted by: created or started before updated. */
export function eventTime(fields: SampledField[]): string | null {
  const times = fields.filter((f) => f.type === 'time');
  const pick =
    times.find((f) => /(created|opened|started|start|triggered|sent|occurred)/i.test(leaf(f.path))) ??
    times.find(
      (f) =>
        TIME_FIRST.test(leaf(f.path)) &&
        !CLOSED_TIME.test(leaf(f.path)) &&
        !/updated|modified/i.test(leaf(f.path)),
    ) ??
    times.find((f) => !CLOSED_TIME.test(leaf(f.path)));
  return pick?.path ?? null;
}

/** The field that holds when an item was closed, resolved or finished. */
export const closedTime = (fields: SampledField[]) =>
  fields.find((f) => f.type === 'time' && CLOSED_TIME.test(leaf(f.path)))?.path ?? null;

/** The one view that fits a sampled source best. Null when its rows give nothing to show. */
export function suggestView(
  sourceId: string,
  what: string,
  rows: readonly DashboardRow[],
  fields = sampledFields(rows),
): SuggestedView | null {
  if (rows.length === 0) return null;
  const numbers = fields.filter((f) => f.type === 'number' && !/(^|_)id$/i.test(leaf(f.path)));
  const time = eventTime(fields);
  const state = byName(
    fields.filter((f) => f.type === 'string'),
    STATE,
  );
  const name =
    byName(
      fields.filter((f) => f.type === 'string' || f.type === 'url'),
      NAME,
    ) ?? fields.find((f) => f.type === 'string' && !f.values);
  const label = nice(what);
  if (rows.length === 1 && numbers[0]) {
    const n = numbers.find((f) => PERCENT.test(leaf(f.path))) ?? numbers[0];
    return {
      label: `${label}: ${nice(leaf(n.path)).toLowerCase()}`,
      why: 'One number: a stat shows it at a glance.',
      widget: {
        type: 'stat',
        w: 3,
        h: 1,
        data: { source: sourceId },
        props: {
          label: `${label}, ${nice(leaf(n.path)).toLowerCase()}`,
          value: n.path,
          ...(PERCENT.test(leaf(n.path)) ? { format: 'percent' as const } : {}),
        },
      },
    };
  }
  // A series over time: one row per point with a number and no item name.
  const series = numbers.slice(0, 2);
  if (time && series.length && !name && rows.length >= 3)
    return {
      label: `${label} over time`,
      why: 'A measure over time: a line shows the trend.',
      widget: {
        type: 'line',
        w: 6,
        h: 2,
        data: { source: sourceId },
        props: { label, x: time, series: series.map((s) => ({ field: s.path, label: nice(leaf(s.path)) })) },
      },
    };
  // Things with a state right now (monitors, services): a status list.
  if (state && name && !time && rows.length <= 50) {
    const value = numbers.find((f) => PERCENT.test(leaf(f.path)));
    return {
      label,
      why: `Each item has a ${leaf(state.path)}: a status list shows which need you.`,
      widget: {
        type: 'status',
        w: 4,
        h: 2,
        data: { source: sourceId },
        props: {
          label,
          name: name.path,
          state: state.path,
          ...(value ? { value: value.path, valueFormat: 'percent' as const } : {}),
        },
      },
    };
  }
  // Events (incidents, issues, deploys): the latest as a list. Counts per day are comparisons.
  if (time && name)
    return {
      label: `Latest ${label.toLowerCase()}`,
      why: 'Items with a time: a list shows the latest first.',
      widget: {
        type: 'list',
        w: 6,
        h: 2,
        data: { source: sourceId, sort: { field: time, dir: 'desc' }, limit: 8 },
        props: {
          label: `Latest ${label.toLowerCase()}`,
          title: name.path,
          ...(state ? { status: state.path } : {}),
          time,
        },
      },
    };
  // Amounts by category: bars.
  const category = fields.find((f) => f.type === 'string');
  if (category && numbers[0] && rows.length <= 30)
    return {
      label,
      why: 'Amounts by category: bars compare them.',
      widget: {
        type: 'bar',
        w: 6,
        h: 2,
        data: { source: sourceId },
        props: {
          label,
          x: category.path,
          horizontal: true,
          series: [{ field: numbers[0].path, label: nice(leaf(numbers[0].path)) }],
        },
      },
    };
  const columns = [name, state, ...numbers, ...fields.filter((f) => f.type === 'string' || f.type === 'time')]
    .filter((f, i, all): f is SampledField => !!f && all.findIndex((g) => g?.path === f.path) === i)
    .slice(0, 5);
  if (!columns.length) return null;
  return {
    label,
    why: 'Items with several values: a table lines them up.',
    widget: {
      type: 'table',
      w: 12,
      h: 2,
      data: { source: sourceId },
      props: {
        label,
        columns: columns.map((c) => ({
          field: c.path,
          label: nice(leaf(c.path)),
          ...(c.type === 'number'
            ? { format: PERCENT.test(leaf(c.path)) ? ('percent' as const) : ('number' as const) }
            : {}),
          ...(c === state ? { status: true } : {}),
        })),
      },
    },
  };
}

// ---------- comparisons ----------

/** A sampled source the comparisons can use. */
export interface SurveyedData {
  id: string;
  source: DashboardSource;
  /** What it reads: the tool and its topic, for matching kinds of data. */
  what: string;
  /** Its name in a legend: "Incidents", "Issues". */
  label: string;
  rows: readonly DashboardRow[];
  fields: SampledField[];
}

export interface SuggestedComparison {
  title: string;
  why: string;
  /** The sources the widget reads, by id (the same ids as the survey's). */
  sources: string[];
  widget: Omit<DashboardWidgetInput, 'id' | 'x' | 'y'>;
}

/** Kinds of event data, by the words in what a source reads. */
const KINDS: { kind: 'problem' | 'work' | 'change' | 'message'; re: RegExp }[] = [
  { kind: 'problem', re: /incident|alert|outage|error|exception|downtime|failure/i },
  { kind: 'work', re: /issue|ticket|bug|task|story/i },
  { kind: 'change', re: /deploy|release|build|rollout|commit|merge|pull/i },
  { kind: 'message', re: /email|message|mail|notification|sms/i },
];
const kindOf = (what: string) => KINDS.find((k) => k.re.test(what));
/** Pairs worth putting side by side: what goes wrong against the work it causes, and what changed against what broke. */
const PAIRS: [string, string][] = [
  ['problem', 'work'],
  ['change', 'problem'],
  ['change', 'work'],
];

/** At most this many comparisons are suggested. */
export const MAX_COMPARISONS = 4;

const lineOf = (
  title: string,
  labels: Record<string, string>,
  merge: { source: string; time: string; as?: string }[],
) => ({
  type: 'line' as const,
  w: 12,
  h: 2,
  data: {
    merge,
    bucket: { field: 'time', by: 'day' as const },
    groupBy: '_source',
    reduce: 'count' as const,
  },
  props: { label: title, x: 'day', group: { by: '_source', y: 'count', labels } },
});

/** Comparisons that make sense across the sampled sources, and within one. */
export function suggestComparisons(data: readonly SurveyedData[]): SuggestedComparison[] {
  const events = data
    .map((d) => ({ ...d, time: eventTime(d.fields), kind: kindOf(d.what) }))
    .filter((d) => d.time && d.rows.length >= 2);
  const out: SuggestedComparison[] = [];
  // Across sources: one line per source, counted per day.
  for (const [a, b] of PAIRS)
    for (const x of events.filter((e) => e.kind?.kind === a))
      for (const y of events.filter((e) => e.kind?.kind === b && e.id !== x.id)) {
        const lx = x.label;
        const ly = y.label;
        out.push({
          title: `${lx} vs ${ly.toLowerCase()} per day`,
          why: `Whether ${ly.toLowerCase()} follow ${lx.toLowerCase()}, on one time axis.`,
          sources: [x.id, y.id],
          widget: lineOf(`${lx} vs ${ly.toLowerCase()} per day`, { [x.id]: lx, [y.id]: ly }, [
            { source: x.id, time: x.time! },
            { source: y.id, time: y.time! },
          ]),
        });
      }
  // Within one source: opened vs closed, when it has both times.
  for (const d of events) {
    const closed = closedTime(d.fields);
    if (!closed || closed === d.time) continue;
    const label = d.label;
    out.push({
      title: `${label}: opened vs closed per day`,
      why: 'Whether the backlog grows or shrinks.',
      sources: [d.id],
      widget: lineOf(
        `${label}: opened vs closed per day`,
        { opened: 'Opened', closed: nice(leaf(closed).replace(/_?at$/i, '')) },
        [
          { source: d.id, time: d.time!, as: 'opened' },
          { source: d.id, time: closed, as: 'closed' },
        ],
      ),
    });
  }
  // Within one source: split by its state (sent vs bounced, up vs down), stacked per day.
  for (const d of events) {
    const state = d.fields.find(
      (f) =>
        f.type === 'string' &&
        f.values &&
        f.values.length >= 2 &&
        f.values.length <= MAX_SERIES &&
        STATE.test(leaf(f.path)),
    );
    if (!state) continue;
    const label = d.label;
    out.push({
      title: `${label} per day by ${leaf(state.path)}`,
      why: `How each ${leaf(state.path)} moves, ${state.values!.join(' vs ')}.`,
      sources: [d.id],
      widget: {
        type: 'bar',
        w: 12,
        h: 2,
        data: { source: d.id, bucket: { field: d.time!, by: 'day' }, groupBy: state.path, reduce: 'count' },
        props: {
          label: `${label} per day by ${leaf(state.path)}`,
          x: 'day',
          group: { by: state.path, y: 'count' },
        },
      },
    });
  }
  return out.slice(0, MAX_COMPARISONS);
}
