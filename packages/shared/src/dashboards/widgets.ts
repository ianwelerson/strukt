import { z } from 'zod';
import { safeLink } from './links';
import type { SourceProblem } from './problems';

/**
 * The dashboard component library's props: one strict zod schema per widget kind. The same
 * schemas validate specs, type the UI kit's components and, as JSON Schema in the widget
 * catalog, tell the AI builder what each prop means. Props name fields of the rows a widget is
 * given (already fetched and transformed by the engine); they never hold fetched data.
 */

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

/** A field of a row: `state`, or a dotted path into it (`meta.branch`). */
export const FieldSchema = z
  .string()
  .regex(/^[A-Za-z_][\w-]*(\.[A-Za-z_][\w-]*)*$/, 'Use a field name, or a dotted path like meta.branch')
  .max(120);

export const VALUE_FORMATS = ['number', 'percent', 'ratio', 'duration', 'money', 'bytes', 'text'] as const;
export const ValueFormatSchema = z
  .enum(VALUE_FORMATS)
  .describe(
    'number: 1,284. percent: the value is already in percent (99.96 → 99.96%). ratio: 0 to 1 shown as percent. duration: milliseconds shown as 1m 52s. money: an amount in `currency`. bytes: 1.2 MB. text: shown as is.',
  );
export type ValueFormat = z.infer<typeof ValueFormatSchema>;

export const STATUS_TONES = ['ok', 'warn', 'bad', 'run', 'off', 'unknown'] as const;
export const StatusToneSchema = z.enum(STATUS_TONES);
export type StatusTone = z.infer<typeof StatusToneSchema>;

/** Maps a service's own state values ("READY", "ERROR") to a tone. Unmapped values use the default map. */
export const StatusMapSchema = z
  .record(z.string().min(1).max(60), StatusToneSchema)
  .describe(
    'State value → ok, warn, bad, run (in progress), off (paused) or unknown. Unlisted values use common defaults.',
  );

const Label = z
  .string()
  .trim()
  .min(1)
  .max(80)
  .describe('The widget title, in plain words: "Failed deploys, 7 days".');
const Empty = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .optional()
  .describe('What the widget says when there are no rows: "No deploys in the last 7 days".');
const Currency = z
  .string()
  .regex(/^[A-Z]{3}$/, 'Use an ISO currency code like USD')
  .optional()
  .describe('ISO 4217 code for money values. Defaults to USD.');

/** A literal link in a spec: http and https only, checked at parse time. */
export const SpecLinkSchema = z
  .string()
  .max(2000)
  .refine((v) => safeLink(v) === v, 'Links must be absolute http or https URLs');

const SeriesSchema = z.strictObject({
  field: FieldSchema.describe('The numeric field this series plots.'),
  label: z.string().trim().min(1).max(40).describe('The legend name.'),
});
const GroupSchema = z
  .strictObject({
    by: FieldSchema.describe('Rows are split into one series per value of this field (at most 4).'),
    y: FieldSchema.describe('The numeric field plotted for each group.'),
    labels: z
      .record(z.string().max(200), z.string().trim().min(1).max(40))
      .optional()
      .describe(
        'Legend names for group values: { "incidents": "Incidents", "issues": "Issues opened" }. Unlisted values show as they are.',
      ),
  })
  .describe('One series per value of a field, instead of naming series.');

const seriesOrGroup = <T extends { series?: unknown; group?: unknown }>(p: T, ctx: z.RefinementCtx) => {
  if ((p.series === undefined) === (p.group === undefined))
    ctx.addIssue({ code: 'custom', message: 'Give either series or group', path: ['series'] });
};

export const StatPropsSchema = z.strictObject({
  label: Label,
  value: FieldSchema.default('value').describe('The field holding the number. The first row is used.'),
  previous: FieldSchema.optional().describe('A field with the previous window’s number; shows the change.'),
  unit: z.string().trim().min(1).max(12).optional().describe('Shown after the number: "%", "ms".'),
  format: ValueFormatSchema.default('number'),
  currency: Currency,
  good: z
    .enum(['high', 'low'])
    .optional()
    .describe('Whether a rise is good (high) or bad (low); colors the change. Leave out when neither.'),
  spark: FieldSchema.optional().describe(
    'A field holding an array of numbers, drawn as a trend under the value.',
  ),
  note: FieldSchema.optional().describe('A field with a short line under the value: "2 on staging".'),
  link: SpecLinkSchema.optional().describe('One http(s) URL the stat opens: the list it counts.'),
  empty: Empty,
});

export const LinePropsSchema = z
  .strictObject({
    label: Label,
    x: FieldSchema.describe(
      'The time field (ISO date or epoch ms) on the horizontal axis, one row per point.',
    ),
    series: z.array(SeriesSchema).min(1).max(MAX_SERIES).optional(),
    group: GroupSchema.optional(),
    area: z.boolean().default(false).describe('Fill under a single series.'),
    yFormat: ValueFormatSchema.default('number'),
    currency: Currency,
    markers: z.boolean().default(false).describe('Dots on each point; for few points.'),
    empty: Empty,
  })
  .superRefine(seriesOrGroup);

export const BarPropsSchema = z
  .strictObject({
    label: Label,
    x: FieldSchema.describe('The category or time bucket of each bar, one row per bar.'),
    series: z.array(SeriesSchema).min(1).max(MAX_SERIES).optional(),
    group: GroupSchema.optional(),
    stacked: z.boolean().default(true).describe('Stack series in one column; false puts them side by side.'),
    horizontal: z.boolean().default(false).describe('Bars run left to right; for long category names.'),
    yFormat: ValueFormatSchema.default('number'),
    currency: Currency,
    empty: Empty,
  })
  .superRefine(seriesOrGroup);

export const SparklinePropsSchema = z.strictObject({
  label: Label,
  value: FieldSchema.default('value').describe('The numeric field of each row; rows in time order.'),
  format: ValueFormatSchema.default('number'),
  currency: Currency,
  empty: Empty,
});

const ColumnSchema = z.strictObject({
  field: FieldSchema,
  label: z.string().trim().min(1).max(40),
  format: ValueFormatSchema.default('text'),
  status: z.boolean().default(false).describe('Show this column as a status pill (tone from `statusMap`).'),
});

const SortSchema = z.strictObject({
  field: FieldSchema,
  dir: z.enum(['asc', 'desc']).default('desc'),
});

const LinkField = FieldSchema.default(ROW_LINK_FIELD).describe(
  'The field holding each item’s URL. Defaults to the source’s link. Only http(s) URLs become links.',
);
const Limit = (d: number) => z.number().int().min(1).max(100).default(d).describe('The most rows shown.');

export const TablePropsSchema = z.strictObject({
  label: Label,
  columns: z.array(ColumnSchema).min(1).max(8),
  statusMap: StatusMapSchema.optional(),
  currency: Currency,
  sort: SortSchema.optional(),
  limit: Limit(10),
  link: LinkField,
  empty: Empty,
});

export const ListPropsSchema = z.strictObject({
  label: Label,
  title: FieldSchema.describe('The item’s main line.'),
  meta: FieldSchema.optional().describe('A second line: branch, commit, who.'),
  status: FieldSchema.optional().describe('A state field shown as a pill.'),
  statusMap: StatusMapSchema.optional(),
  time: FieldSchema.optional().describe('A time field shown as an age (12m, 3h).'),
  link: LinkField,
  limit: Limit(5),
  empty: Empty,
});

export const StatusPropsSchema = z.strictObject({
  label: Label,
  name: FieldSchema.default('name').describe('What each row is: a service, a monitor.'),
  state: FieldSchema.default('state').describe('Its state, mapped to a tone.'),
  value: FieldSchema.optional().describe('A short value beside it: 99.98%, 12m.'),
  valueFormat: ValueFormatSchema.default('text'),
  statusMap: StatusMapSchema.optional(),
  link: LinkField,
  limit: Limit(8),
  empty: Empty,
});

export const ProgressPropsSchema = z
  .strictObject({
    label: Label,
    value: FieldSchema.default('value').describe('The amount used. The first row is used.'),
    max: z.number().positive().optional().describe('The limit, when it is fixed.'),
    maxField: FieldSchema.optional().describe('A field holding the limit, when the service reports it.'),
    format: ValueFormatSchema.default('number'),
    currency: Currency,
    unit: z.string().trim().min(1).max(20).optional().describe('What is counted: "emails".'),
    warn: z
      .number()
      .min(1)
      .max(100)
      .default(80)
      .describe('Percent of the limit that turns the bar to warning.'),
    note: FieldSchema.optional().describe('A field with a short line under the bar: "Resets 1 Dec".'),
    empty: Empty,
  })
  .superRefine((p, ctx) => {
    if ((p.max === undefined) === (p.maxField === undefined))
      ctx.addIssue({ code: 'custom', message: 'Give either max or maxField', path: ['max'] });
  });

export const TimelinePropsSchema = z.strictObject({
  label: Label,
  time: FieldSchema.default('time').describe('When the event happened (ISO date or epoch ms).'),
  end: FieldSchema.optional().describe('When it ended, for events with a duration (incidents).'),
  title: FieldSchema.default('title').describe('What the event was, shown on hover.'),
  kind: FieldSchema.default(ROW_SOURCE_FIELD).describe(
    'The field that sorts events into kinds. Defaults to the source.',
  ),
  kinds: z
    .array(z.strictObject({ value: z.string().min(1).max(60), label: z.string().trim().min(1).max(40) }))
    .min(1)
    .max(MAX_SERIES)
    .describe('The kinds in legend order; each keeps its color. Events of other kinds are left out.'),
  link: LinkField,
  empty: Empty,
});

/** Markdown links must be http(s); anything else fails the spec (and is never rendered). */
const markdownLinksAreSafe = (md: string) =>
  [...md.matchAll(/\]\(([^)\s]*)[^)]*\)/g)].every((m) => safeLink(m[1]) !== null);

export const TextPropsSchema = z.strictObject({
  label: Label.optional(),
  markdown: z
    .string()
    .min(1)
    .max(4000)
    .refine(markdownLinksAreSafe, 'Links in text must be absolute http or https URLs')
    .describe('Static notes. Paragraphs, lists, **bold**, *italic*, `code` and [links](https://…). No HTML.'),
});

export const SectionPropsSchema = z.strictObject({
  title: z.string().trim().min(1).max(80),
  note: z.string().trim().min(1).max(200).optional(),
});

export const WIDGET_PROPS = {
  stat: StatPropsSchema,
  line: LinePropsSchema,
  bar: BarPropsSchema,
  sparkline: SparklinePropsSchema,
  table: TablePropsSchema,
  list: ListPropsSchema,
  status: StatusPropsSchema,
  progress: ProgressPropsSchema,
  timeline: TimelinePropsSchema,
  text: TextPropsSchema,
  section: SectionPropsSchema,
} as const satisfies Record<WidgetKind, z.ZodType>;

export type StatProps = z.output<typeof StatPropsSchema>;
export type LineProps = z.output<typeof LinePropsSchema>;
export type BarProps = z.output<typeof BarPropsSchema>;
export type SparklineProps = z.output<typeof SparklinePropsSchema>;
export type TableProps = z.output<typeof TablePropsSchema>;
export type ListProps = z.output<typeof ListPropsSchema>;
export type StatusProps = z.output<typeof StatusPropsSchema>;
export type ProgressProps = z.output<typeof ProgressPropsSchema>;
export type TimelineProps = z.output<typeof TimelinePropsSchema>;
export type TextProps = z.output<typeof TextPropsSchema>;
export type SectionProps = z.output<typeof SectionPropsSchema>;
export type WidgetPropsByKind = { [K in WidgetKind]: z.output<(typeof WIDGET_PROPS)[K]> };

/**
 * What a widget is given to draw: rows the engine already fetched, read and transformed. The
 * UI kit renders only from this and the spec; it never fetches.
 */
export type DashboardRow = Readonly<Record<string, unknown>>;
export interface WidgetResult {
  rows: readonly DashboardRow[];
  /** When the rows were fetched, epoch ms. */
  updatedAt?: number;
  /** Older than the refresh interval (offline, paused, backing off). */
  stale?: boolean;
  /** The last refresh failed, in plain words. Rows, if any, are the last good ones. */
  error?: string;
  /** The source had more rows than a refresh keeps. */
  truncated?: boolean;
  /** Why its rows aren't current, with one fix. `error` then holds its reason, never a raw error. */
  problem?: SourceProblem;
}
