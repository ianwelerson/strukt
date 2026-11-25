import { z } from 'zod';
import { safeLink } from './links';
import { FieldSchema, WIDGET_KINDS, WIDGET_PROPS, isStaticWidgetKind, type WidgetKind } from './widgets';

/**
 * The dashboard spec, version 1: what lives in `.strukt/dashboards/<id>.json` and is meant to
 * be committed. It is declarative: sources (exact read-only MCP calls), how each result is
 * read, a small fixed set of transforms, and widgets on a 12-column grid. Nothing in it runs
 * as code, and it never holds secrets or fetched data (those stay on the Mac).
 */

export const DASHBOARD_SPEC_VERSION = 1;
export const GRID_COLUMNS = 12;
export const MAX_WIDGET_HEIGHT = 8;
export const MAX_SOURCES = 12;
export const MAX_WIDGETS = 48;
/** The default refresh, and the fastest any source may refresh. */
export const DEFAULT_REFRESH = '5m';
export const MIN_REFRESH_MS = 60_000;
export const MAX_REFRESH_MS = 24 * 60 * 60_000;

const Id = z
  .string()
  .regex(/^[a-z0-9][a-z0-9-]{0,47}$/, 'Use lowercase letters, digits and dashes')
  .describe('A short id: lowercase letters, digits and dashes.');

/** A project's id (`prj_…`), as an app dashboard's source names it. */
export const ProjectRefSchema = z
  .string()
  .regex(/^[a-z0-9][a-z0-9_-]{0,63}$/, 'Not a project id')
  .describe("A project's id.");

/** `30s` is too fast; `1m` to `24h`. */
export const RefreshSchema = z
  .string()
  .regex(/^\d{1,4}(m|h)$/, 'Use minutes or hours, like 5m or 1h')
  .refine((v) => {
    const ms = refreshMs(v);
    return ms >= MIN_REFRESH_MS && ms <= MAX_REFRESH_MS;
  }, 'Refresh between 1m and 24h')
  .describe('How often the daemon refreshes: 1m to 24h, like 5m or 1h.');

export function refreshMs(value: string): number {
  const m = /^(\d+)(m|h)$/.exec(value);
  if (!m) return NaN;
  return Number(m[1]) * (m[2] === 'h' ? 3_600_000 : 60_000);
}

// ---------- arguments and templates ----------

/**
 * Argument strings may hold only these templates: `{{now}}`, offsets like `{{now-7d}}`,
 * `{{var.name}}` and project values like `{{env.Main.url}}`. No other string building.
 */
const TEMPLATE = /\{\{\s*([^{}]*?)\s*\}\}/g;
const TEMPLATE_FORMS = [
  /^now$/,
  /^now[+-]\d{1,4}[mhdw]$/,
  /^now-var\.[A-Za-z_][\w-]{0,47}$/,
  /^var\.[A-Za-z_][\w-]{0,47}$/,
  /^env\.[A-Za-z0-9_-]{1,48}\.(url|name|branch)$/,
];
export const templateRefs = (value: string) => [...value.matchAll(TEMPLATE)].map((m) => m[1] ?? '');
const validTemplates = (value: string) =>
  !/\{\{|\}\}/.test(value.replace(TEMPLATE, '')) &&
  templateRefs(value).every((ref) => TEMPLATE_FORMS.some((f) => f.test(ref)));

const ArgString = z.string().max(2000).refine(validTemplates, {
  message: 'Templates allowed: {{now}}, {{now-7d}}, {{now-var.range}}, {{var.name}}, {{env.Name.url}}',
});
type ArgValue = string | number | boolean | null | ArgValue[] | { [key: string]: ArgValue };
export const ArgValueSchema: z.ZodType<ArgValue> = z.lazy(() =>
  z.union([
    ArgString,
    z.number(),
    z.boolean(),
    z.null(),
    z.array(ArgValueSchema).max(50),
    z.record(z.string().max(80), ArgValueSchema),
  ]),
);

// ---------- secrets ----------

const SECRET_WORDS = new Set([
  'token',
  'secret',
  'password',
  'passwd',
  'passphrase',
  'apikey',
  'authorization',
  'auth',
  'cookie',
  'credential',
  'credentials',
  'bearer',
  'privatekey',
  'accesskey',
  'clientsecret',
  'session',
]);
/** `apiKey`, `api_key`, `access-token`, `password` → true; `limit`, `projectId`, `sortKey` → false. */
export function isSecretName(name: string): boolean {
  const words = name
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  if (words.length === 1 && words[0] === 'key') return true;
  for (let i = 0; i < words.length; i++) {
    if (SECRET_WORDS.has(words[i]!)) return true;
    if (i + 1 < words.length && SECRET_WORDS.has(words[i]! + words[i + 1]!)) return true;
  }
  return false;
}
const SECRET_SHAPES = [
  /^(sk|pk|rk)[-_][A-Za-z0-9_-]{16,}/,
  /^gh[pousr]_[A-Za-z0-9]{20,}/,
  /^github_pat_/,
  /^xox[abposr]-/,
  /^lin_(api|oauth)_/,
  /^re_[A-Za-z0-9]{16,}/,
  /^AKIA[0-9A-Z]{16}$/,
  /^eyJ[\w-]{8,}\.[\w-]{8,}\./,
  /^(bearer|basic)\s+\S{8,}/i,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
];
/** A value shaped like a token or key from a common service. */
export const looksLikeSecret = (value: string) => SECRET_SHAPES.some((re) => re.test(value.trim()));

/** Every key path and string value in an argument tree that looks like a secret. */
function findSecrets(value: unknown, path: (string | number)[], out: (string | number)[][]): void {
  if (typeof value === 'string') {
    if (looksLikeSecret(value)) out.push(path);
  } else if (Array.isArray(value)) {
    value.forEach((v, i) => findSecrets(v, [...path, i], out));
  } else if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      if (isSecretName(k)) out.push([...path, k]);
      else findSecrets(v, [...path, k], out);
    }
  }
}

// ---------- sources and reading ----------

/** A JSONPath subset: `$`, `.name`, `[*]`, `[0]`. No filters, no scripts. */
export const JsonPathSchema = z
  .string()
  .max(200)
  .regex(/^\$(\.[A-Za-z_][\w-]*|\[\*\]|\[\d{1,4}\])*$/, 'Use $.a.b, [*] and [0] only');

/** Linear-time patterns only: no backreferences or lookarounds. */
const UNSUPPORTED_PATTERN = /\\[1-9]|\\k<|\(\?[=!]|\(\?<[=!]/;
export const PatternSchema = z
  .string()
  .min(1)
  .max(500)
  .refine((p) => !UNSUPPORTED_PATTERN.test(p), 'No backreferences or lookarounds')
  .refine((p) => {
    try {
      new RegExp(p, 'mu');
      return true;
    } catch {
      return false;
    }
  }, 'Not a valid pattern')
  .refine((p) => /\(\?<[A-Za-z_]\w*>/.test(p), 'Name what each group captures, like (?<value>\\d+)');

export const ReadRuleSchema = z.discriminatedUnion('from', [
  z.strictObject({
    from: z.literal('structured'),
    path: JsonPathSchema.default('$').describe('Where the rows are in structuredContent.'),
  }),
  z.strictObject({
    from: z.literal('text-json'),
    path: JsonPathSchema.default('$').describe('Where the rows are in the text parsed as JSON.'),
  }),
  z.strictObject({
    from: z.literal('text-pattern'),
    pattern: PatternSchema.describe('Run over the text, multiline; each match is a row of its named groups.'),
  }),
  z.strictObject({
    from: z.literal('model'),
    fields: z
      .array(FieldSchema)
      .min(1)
      .max(20)
      .describe('The fields a small model extracts on each refresh.'),
  }),
]);
export type ReadRule = z.infer<typeof ReadRuleSchema>;

/**
 * A source's link: a field of each item that holds its URL (`inspectorUrl`), or an http(s)
 * template over the item's fields (`https://example.com/items/{{id}}`). In a template the
 * scheme and host are literal, so the data can never choose where a link goes.
 */
export const SourceLinkSchema = z
  .string()
  .min(1)
  .max(500)
  .refine((v) => {
    if (FieldSchema.safeParse(v).success) return true;
    const m = /^(https?:\/\/[^/{}?#]+)([/?#].*)?$/.exec(v);
    if (!m || safeLink(`${m[1]}/`) === null) return false;
    const rest = m[2] ?? '';
    return (
      templateRefs(rest).every((ref) => FieldSchema.safeParse(ref).success) &&
      !/\{\{|\}\}/.test(rest.replace(TEMPLATE, ''))
    );
  }, 'Use a field name, or an http(s) URL template like https://example.com/items/{{id}}');

export const SourceSchema = z
  .strictObject({
    project: ProjectRefSchema.optional().describe(
      'Only in app dashboards: the id of the project whose server this is.',
    ),
    server: Id.describe('The MCP server id.'),
    tool: z.string().min(1).max(120).optional().describe('The tool to call. Give a tool or a resource.'),
    resource: z.string().min(1).max(500).optional().describe('A resource URI to read instead of a tool.'),
    args: z.record(z.string().max(80), ArgValueSchema).default({}),
    read: ReadRuleSchema,
    fields: z
      .record(FieldSchema, FieldSchema)
      .optional()
      .describe('Rename fields of each row: { "at": "createdAt" }.'),
    link: SourceLinkSchema.optional(),
    refresh: RefreshSchema.optional().describe('Overrides the dashboard’s refresh for this source.'),
    keep: z
      .string()
      .regex(/^\d{1,3}d$/, 'Use days, like 30d')
      .optional()
      .describe('Keep each refresh’s value this long, for tools that only return "now".'),
  })
  .superRefine((s, ctx) => {
    if ((s.tool === undefined) === (s.resource === undefined))
      ctx.addIssue({ code: 'custom', message: 'Give a tool or a resource', path: ['tool'] });
  });
export type DashboardSource = z.infer<typeof SourceSchema>;

// ---------- transforms ----------

const Scalar = z.union([z.string().max(200), z.number(), z.boolean(), z.null()]);
/** A filter value bound to a var: `"{{var.status}}"`. An empty value keeps every row. */
export const VAR_REF = /^\{\{\s*var\.([A-Za-z_][\w-]{0,47})\s*\}\}$/;
const FilterCondition = z.union([
  Scalar,
  z.strictObject({ in: z.array(Scalar).min(1).max(50) }),
  z
    .strictObject({
      gt: z.number().optional(),
      gte: z.number().optional(),
      lt: z.number().optional(),
      lte: z.number().optional(),
    })
    .refine((r) => Object.keys(r).length > 0, 'Give at least one bound'),
]);
export const REDUCERS = ['count', 'sum', 'avg', 'min', 'max', 'median', 'latest', 'first'] as const;
const Reduce = z.union([
  z.literal('count'),
  z.strictObject({ op: z.enum(REDUCERS), field: FieldSchema.optional(), as: FieldSchema.optional() }),
]);

export const WidgetDataSchema = z
  .strictObject({
    source: Id.optional().describe('The source the rows come from.'),
    filter: z
      .record(FieldSchema, FilterCondition)
      .optional()
      .describe('Keep rows where every field matches.'),
    groupBy: FieldSchema.optional(),
    bucket: z
      .strictObject({ field: FieldSchema, by: z.enum(['hour', 'day', 'week', 'month']) })
      .optional()
      .describe('Group rows by a time field into buckets.'),
    reduce: z.union([Reduce, z.array(Reduce).min(1).max(MAX_WIDGETS)]).optional(),
    ratio: z
      .strictObject({ of: Reduce, to: Reduce, as: FieldSchema.default('value') })
      .optional()
      .describe('One reduction divided by another.'),
    sort: z.strictObject({ field: FieldSchema, dir: z.enum(['asc', 'desc']).default('desc') }).optional(),
    limit: z.number().int().min(1).max(1000).optional(),
    merge: z
      .array(
        z.strictObject({
          source: Id,
          time: FieldSchema,
          title: FieldSchema.optional(),
          as: Id.optional().describe(
            'The name these rows carry in _source instead of the source id. Lets one source compare two of its own times, like opened (createdAt) vs closed (completedAt).',
          ),
        }),
      )
      .min(2)
      .max(4)
      .optional()
      .describe(
        'Rows of several sources (or one source at two times) on one time axis; each row keeps its source, or its as, in _source.',
      ),
    join: z
      .strictObject({ source: Id, on: FieldSchema, with: FieldSchema.optional() })
      .optional()
      .describe('Add fields from another source’s rows with an equal key.'),
  })
  .superRefine((d, ctx) => {
    if ((d.source === undefined) === (d.merge === undefined))
      ctx.addIssue({ code: 'custom', message: 'Give a source, or merge several', path: ['source'] });
    const tags = (d.merge ?? []).map((m) => m.as ?? m.source);
    if (new Set(tags).size !== tags.length)
      ctx.addIssue({
        code: 'custom',
        message: 'Each merged part needs its own name: give the repeated source an as',
        path: ['merge'],
      });
  });
export type WidgetData = z.infer<typeof WidgetDataSchema>;

// ---------- widgets ----------

const Place = {
  id: Id,
  x: z
    .number()
    .int()
    .min(0)
    .max(GRID_COLUMNS - 1)
    .describe('Column, 0 to 11.'),
  y: z.number().int().min(0).max(200).describe('Row, from 0.'),
  w: z.number().int().min(1).max(GRID_COLUMNS).describe('Width in columns, 1 to 12.'),
  h: z.number().int().min(1).max(MAX_WIDGET_HEIGHT).describe('Height in rows, 1 to 8.'),
  repeat: z
    .literal(true)
    .optional()
    .describe(
      'Shows data another widget already shows, a second way. Only when the user asked for it: each piece of data appears once by default.',
    ),
};

const widgetOf = <K extends WidgetKind>(kind: K) =>
  z.strictObject({
    ...Place,
    type: z.literal(kind),
    ...(isStaticWidgetKind(kind) ? {} : { data: WidgetDataSchema }),
    props: WIDGET_PROPS[kind],
  });

export const WidgetSchema = z.discriminatedUnion(
  'type',
  WIDGET_KINDS.map((k) => widgetOf(k)) as unknown as [
    ReturnType<typeof widgetOf<'stat'>>,
    ...ReturnType<typeof widgetOf<WidgetKind>>[],
  ],
);

type Placed = { id: string; x: number; y: number; w: number; h: number; repeat?: true };
type WidgetOf<K extends WidgetKind, In extends boolean> = Placed & {
  type: K;
  props: In extends true ? z.input<(typeof WIDGET_PROPS)[K]> : z.output<(typeof WIDGET_PROPS)[K]>;
} & (K extends 'text' | 'section'
    ? { data?: never }
    : { data: In extends true ? z.input<typeof WidgetDataSchema> : WidgetData });
/** A parsed widget: defaults filled in. */
export type DashboardWidget = { [K in WidgetKind]: WidgetOf<K, false> }[WidgetKind];
export type DashboardWidgetOf<K extends WidgetKind> = WidgetOf<K, false>;
/** A widget as written in a spec file (defaults optional). */
export type DashboardWidgetInput = { [K in WidgetKind]: WidgetOf<K, true> }[WidgetKind];

// ---------- controls: the range and filter bar ----------

/** A span of time a range control offers: `24h`, `7d`, `30d`. */
export const DurationSchema = z.string().regex(/^\d{1,4}[mhdw]$/, 'Use a span like 24h, 7d or 30d');
export const MAX_CONTROLS = 4;

/**
 * A control in the dashboard's header, bound to one of its vars (decision 13). The var's value in
 * `vars` is the default everyone gets. A viewer's own choice stays on their Mac. A `range` var is
 * used in arguments as `{{now-var.range}}`. A `filter` var is used in arguments as `{{var.status}}`
 * or as a widget filter value `"{{var.status}}"`, where an empty value keeps every row.
 */
export const ControlSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('range'),
    var: z.string().regex(/^[A-Za-z_][\w-]{0,47}$/),
    label: z.string().trim().min(1).max(30).default('Range'),
    options: z.array(DurationSchema).min(2).max(6).describe('The spans offered, like ["24h", "7d", "30d"].'),
  }),
  z.strictObject({
    kind: z.literal('filter'),
    var: z.string().regex(/^[A-Za-z_][\w-]{0,47}$/),
    label: z.string().trim().min(1).max(30),
    options: z
      .array(z.strictObject({ value: z.string().min(1).max(100), label: z.string().trim().min(1).max(40) }))
      .min(1)
      .max(20)
      .describe('The values offered. "All" (an empty value) is always offered first.'),
  }),
]);
export type DashboardControl = z.infer<typeof ControlSchema>;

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

// ---------- the spec ----------

export const DashboardSpecSchema = z
  .strictObject({
    version: z.literal(DASHBOARD_SPEC_VERSION),
    id: Id,
    title: z.string().trim().min(1).max(80),
    description: z.string().trim().min(1).max(300).optional(),
    refresh: RefreshSchema.default(DEFAULT_REFRESH),
    columns: z.literal(GRID_COLUMNS).default(GRID_COLUMNS),
    vars: z
      .record(
        z.string().regex(/^[A-Za-z_][\w-]{0,47}$/),
        z.union([z.string().max(200), z.number(), z.boolean()]),
      )
      .default({}),
    controls: z
      .array(ControlSchema)
      .max(MAX_CONTROLS)
      .optional()
      .describe(
        'A range and filter bar in the header, each bound to a var. Its value in vars is the default.',
      ),
    sources: z.record(Id, SourceSchema).default({}),
    widgets: z.array(WidgetSchema).max(MAX_WIDGETS),
  })
  .superRefine((spec, ctx) => {
    const sourceIds = Object.keys(spec.sources);
    if (sourceIds.length > MAX_SOURCES)
      ctx.addIssue({ code: 'custom', message: `At most ${MAX_SOURCES} sources`, path: ['sources'] });

    // No secrets: not in arguments, not in vars.
    for (const [id, source] of Object.entries(spec.sources)) {
      const found: (string | number)[][] = [];
      findSecrets(source.args, ['sources', id, 'args'], found);
      for (const path of found)
        ctx.addIssue({
          code: 'custom',
          message: 'Secrets never go in a dashboard; the server’s sign-in holds them',
          path,
        });
      for (const ref of templateRefs(JSON.stringify(source.args)))
        if (ref.startsWith('var.') && !(ref.slice(4) in spec.vars))
          ctx.addIssue({
            code: 'custom',
            message: `No var named ${ref.slice(4)}`,
            path: ['sources', id, 'args'],
          });
    }
    for (const [name, value] of Object.entries(spec.vars))
      if (isSecretName(name) || (typeof value === 'string' && looksLikeSecret(value)))
        ctx.addIssue({ code: 'custom', message: 'Secrets never go in a dashboard', path: ['vars', name] });

    // Controls: each bound to its own declared var, whose value is one it offers.
    const bound = new Set<string>();
    (spec.controls ?? []).forEach((c, i) => {
      if (bound.has(c.var))
        ctx.addIssue({ code: 'custom', message: `Two controls use ${c.var}`, path: ['controls', i, 'var'] });
      bound.add(c.var);
      if (!(c.var in spec.vars))
        ctx.addIssue({
          code: 'custom',
          message: `Declare ${c.var} in vars with its default`,
          path: ['controls', i, 'var'],
        });
      else if (!controlAllows(c, spec.vars[c.var]))
        ctx.addIssue({
          code: 'custom',
          message: `The default of ${c.var} must be one of its options${c.kind === 'filter' ? ', or empty for All' : ''}`,
          path: ['vars', c.var],
        });
    });
    // `{{now-var.x}}` needs a range control on x.
    for (const [id, source] of Object.entries(spec.sources))
      for (const ref of templateRefs(JSON.stringify(source.args)))
        if (ref.startsWith('now-var.')) {
          const name = ref.slice('now-var.'.length);
          if (!(spec.controls ?? []).some((c) => c.kind === 'range' && c.var === name))
            ctx.addIssue({
              code: 'custom',
              message: `{{${ref}}} needs a range control on ${name}`,
              path: ['sources', id, 'args'],
            });
        }

    // Widgets: unique ids, known sources, on the grid, no overlaps.
    const seen = new Set<string>();
    const cells = new Map<string, string>();
    spec.widgets.forEach((w, i) => {
      if (seen.has(w.id))
        ctx.addIssue({
          code: 'custom',
          message: `Two widgets are named ${w.id}`,
          path: ['widgets', i, 'id'],
        });
      seen.add(w.id);
      if (w.x + w.w > GRID_COLUMNS)
        ctx.addIssue({
          code: 'custom',
          message: `Goes past column ${GRID_COLUMNS}`,
          path: ['widgets', i, 'w'],
        });
      const data = (w as { data?: WidgetData }).data;
      for (const [field, cond] of Object.entries(data?.filter ?? {})) {
        const ref = typeof cond === 'string' ? VAR_REF.exec(cond) : null;
        if (ref && !(ref[1]! in spec.vars))
          ctx.addIssue({
            code: 'custom',
            message: `No var named ${ref[1]}`,
            path: ['widgets', i, 'data', 'filter', field],
          });
      }
      if (data) {
        const used = [data.source, ...(data.merge ?? []).map((m) => m.source), data.join?.source];
        for (const s of used)
          if (s !== undefined && !sourceIds.includes(s))
            ctx.addIssue({ code: 'custom', message: `No source named ${s}`, path: ['widgets', i, 'data'] });
      }
      for (let dx = 0; dx < w.w; dx++)
        for (let dy = 0; dy < w.h; dy++) {
          const cell = `${w.x + dx},${w.y + dy}`;
          const other = cells.get(cell);
          if (other && other !== w.id) {
            ctx.addIssue({ code: 'custom', message: `Overlaps ${other}`, path: ['widgets', i] });
            return;
          }
          cells.set(cell, w.id);
        }
    });
  });

export type DashboardSpec = Omit<z.output<typeof DashboardSpecSchema>, 'widgets'> & {
  widgets: DashboardWidget[];
};
export type DashboardSpecInput = Omit<z.input<typeof DashboardSpecSchema>, 'widgets'> & {
  widgets: DashboardWidgetInput[];
};

/** Parses a spec file's JSON value; throws a ZodError with every problem. */
export const parseDashboardSpec = (value: unknown): DashboardSpec =>
  DashboardSpecSchema.parse(value) as DashboardSpec;
export const safeParseDashboardSpec = (value: unknown) =>
  DashboardSpecSchema.safeParse(value) as z.ZodSafeParseResult<DashboardSpec>;

/** Parses one widget on its own (the builder's proposals, the inspector). */
export const parseDashboardWidget = (value: unknown): DashboardWidget =>
  WidgetSchema.parse(value) as DashboardWidget;
