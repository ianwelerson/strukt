import {
  applyDashboardChange,
  bindDataVars,
  DashboardChangeOpsSchema,
  DashboardSpecSchema,
  diffDashboards,
  isEmptyDiff,
  isStaticWidgetKind,
  issueLines,
  looksLikeLookup,
  ReadRuleSchema,
  refreshMs,
  sampledFields,
  SourceSchema,
  StruktError,
  WidgetDataSchema,
  widgetCatalogForAgent,
  type DashboardBuilt,
  type DashboardChangePreview,
  type DashboardPlanPreview,
  type DashboardRow,
  type DashboardSource,
  type DashboardSpec,
  type PlannedCall,
  type SampledField,
  type WidgetData,
  type WidgetResult,
} from '@strukt/shared';
import { z } from 'zod';
import type { DashboardsService } from './engine';
import { stableJson } from './templates';
import { fieldProblems } from './fieldCheck';
import { transform } from './transforms';
import {
  requiredArgs,
  rowsFromRaw,
  suggestComparisons,
  suggestView,
  topicsOf,
  toolUse,
  type SuggestedComparison,
  type SuggestedView,
  type SurveyedData,
  type ToolUse,
} from './survey';
import { duplicateViews } from './views';

/**
 * Building and changing dashboards with AI (D18.7). The project chat's agent reads the widget
 * catalog, samples sources with one read-only call each (the engine's `test`, which refuses a tool
 * marked destructive, and one not marked read-only unless you allowed that exact call), and
 * proposes a spec or a change. An unmarked lookup tool is proposed unsampled, as Asks first. A proposal
 * is checked and sampled here before any card is shown; what fails goes back to the agent with
 * every problem. Saving and approving happen only after you confirm the card.
 */

/** The rows of a sample the agent and the card see; the rest are counted. */
export const SAMPLE_ROWS = 20;

/** A project's id, or null for an app dashboard in Home whose sources each name their project (D18.9). */
const ProjectId = z.string().min(1).max(64).nullable().default(null);
const Vars = z.record(z.string(), z.union([z.string().max(200), z.number(), z.boolean()]));

export const SampleSourceInput = z.strictObject({
  projectId: ProjectId,
  source: z
    .record(z.string(), z.unknown())
    .describe('A whole source as in a spec: server, tool, args, read, and optionally fields and link.'),
  vars: Vars.optional().describe('Values for {{var.name}} templates in the arguments.'),
});
export const ProposeDashboardInput = z.strictObject({
  projectId: ProjectId,
  spec: z
    .record(z.string(), z.unknown())
    .describe('The whole dashboard spec, version 1, as dashboardBuilder_catalog describes it.'),
});
export const SurveyServersInput = z.strictObject({
  projectId: ProjectId,
  servers: z
    .array(
      z.strictObject({
        server: z.string().regex(/^[a-z0-9][a-z0-9-]{0,47}$/),
        project: z
          .string()
          .regex(/^[a-z0-9][a-z0-9_-]{0,63}$/)
          .optional()
          .describe("App dashboards only: the project whose server it is, as a source's project."),
      }),
    )
    .min(1)
    .max(6)
    .describe('The servers the dashboard reads.'),
});
export const ChangeDashboardInput = DashboardChangeOpsSchema.extend({
  projectId: ProjectId,
  dashboardId: z.string().regex(/^[a-z0-9][a-z0-9-]{0,47}$/),
});

export interface SourceSample {
  rows: DashboardRow[];
  /** How many rows the call returned in all. */
  total: number;
  truncated: boolean;
  error: string | null;
  /** Refresh (and sampling) never makes this call. */
  refused: boolean;
  /** Refused because its tool isn't marked read-only and the call isn't allowed yet. */
  unmarked: boolean;
  /** Each field of the sampled rows with its path and type: chart only these. */
  fields: SampledField[];
}

/** Where specs are read and saved: a project's `.strukt/dashboards/`, or the app's (null). */
export interface DashboardSpecFiles {
  get(projectId: string | null, id: string): DashboardSpec | null;
  save(projectId: string | null, spec: unknown): DashboardSpec;
  /**
   * Saves a confirmed change by the rules of ADR 0032: a structural change to a committed
   * project dashboard goes into a space. Without it every change is saved with `save`.
   */
  saveChange?(
    projectId: string,
    spec: DashboardSpec,
  ): Promise<{ spec: DashboardSpec; space: NonNullable<DashboardBuilt['space']> | null }>;
}

/** One tool of a surveyed server: how it can be used, and for a sampled one its data and view. */
export interface SurveyTool {
  tool: string;
  description: string | null;
  use: ToolUse;
  /** The arguments it needs before it can be sampled (needs-args). */
  needs?: string[];
  /** A sampled tool: its source id in the suggestions, the source, rows and fields. */
  sourceId?: string;
  source?: DashboardSource;
  rows?: number;
  fields?: SampledField[];
  /** The one view that fits its data best. Null when its rows show nothing. */
  view?: SuggestedView | null;
  /** Why the sample gave nothing to show. */
  error?: string;
}

export interface DashboardSurvey {
  servers: { server: string; project: string | null; groups: { topic: string; tools: SurveyTool[] }[] }[];
  comparisons: SuggestedComparison[];
  /** Tools left unsampled because the survey reached its limit. */
  notSampled: string[];
  rules: string[];
}

/** The survey samples at most this many tools, so one survey stays within a server's rate cap. */
export const MAX_SURVEY_SAMPLES = 16;

const SURVEY_RULES = [
  'Offer what the survey found, grouped by topic, for the user to pick: not only the first few tools. Name tools that need arguments (needs-args) or ask first, so the user knows they exist.',
  'Each piece of data appears once, in the view suggested for it. Never offer two widgets over the same tool and fields. A second view only when the user asks for it, with repeat: true.',
  'Offer the comparisons as their own picks. A comparison is a new view, not a repeat. The user can also ask for one in the chat: merge the sources on one time axis, bucket by day, group by _source, count, and name each line with group.labels.',
  'Use the suggested source ids and sources as they are when you propose. Lay widgets out so a row holds widgets of about the same height: stats together, charts and lists together.',
];

/** Rows sampled for a proposed dashboard, kept briefly so a confirmed build shows them at once. */
const recentSamples = new Map<string, { rows: Record<string, DashboardRow[]>; at: number }>();
const SAMPLE_KEEP_MS = 30 * 60_000;
const SAMPLE_KEEP_COUNT = 20;
const sampleKey = (projectId: string | null, spec: DashboardSpec) =>
  `${projectId ?? ''}\n${stableJson(spec)}`;
function keepSamples(key: string, rows: Record<string, DashboardRow[]>, at: number) {
  recentSamples.delete(key);
  recentSamples.set(key, { rows, at });
  for (const [k, v] of recentSamples)
    if (recentSamples.size > SAMPLE_KEEP_COUNT || at - v.at > SAMPLE_KEEP_MS) recentSamples.delete(k);
}

export interface DashboardBuilderDeps {
  dashboards: Pick<DashboardsService, 'test' | 'approve'> &
    Partial<Pick<DashboardsService, 'tools' | 'seed' | 'refresh'>>;
  files: DashboardSpecFiles;
  now?: () => number;
}

const SPEC_GUIDE = {
  file: 'A project dashboard is .strukt/dashboards/<id>.json in its repo; an app dashboard (Home, projectId null) is saved on this Mac. Declarative: nothing in it runs as code. No secrets and no fetched data in it.',
  shape: {
    version: 1,
    id: 'lowercase-id',
    title: 'Up to 80 characters',
    description: 'Optional',
    refresh: '5m (1m to 24h; a source may override it)',
    vars: { name: 'Values for {{var.name}} in arguments' },
    sources: { 'source-id': 'A source: one exact MCP call, below' },
    widgets: ['Widgets on the 12-column grid, from the catalog'],
  },
  source: {
    project:
      'App dashboards only (projectId null): the id of the project whose server this is, so it is reached through that project. Leave it out for a server added for the whole app, and in a project dashboard.',
    server: 'The MCP server id (from mcp_tools / the snapshot).',
    tool: 'The tool to call: one marked readOnlyHint: true and not destructiveHint, or an unmarked lookup (see rules).',
    resource:
      'Instead of a tool: a resource URI the server lists (mcp_resources shows them). Reading a resource changes nothing; a JSON resource reads with "structured", text with "text-json" or "text-pattern".',
    args: 'The exact arguments. Strings may use {{now}}, {{now-7d}}, {{var.name}}, {{env.Name.url}}.',
    read: z.toJSONSchema(ReadRuleSchema, { io: 'input', unrepresentable: 'any' }),
    fields: 'Optional renames per row: { "at": "createdAt" }.',
    link: 'Optional: the field holding each item’s URL, or https://host/path/{{id}}.',
    refresh: 'Optional, like 15m.',
    keep: 'Optional, like 30d: keep each refresh’s rows, for tools that only answer "now".',
  },
  widgetData: z.toJSONSchema(WidgetDataSchema, { io: 'input', unrepresentable: 'any' }),
  rules: [
    'Sample every source with dashboardBuilder_sample before proposing it, and read its fields from the rows.',
    'Tools marked read-only (and not destructive) can be sampled and refreshed.',
    'A tool its server marks neither read-only nor destructive, whose name reads like a lookup (get, list, search, find, query, show…), can be proposed without a sample: the card shows it as Asks first, and it refreshes only after the user allows the exact call on the dashboard. Read its fields from its outputSchema or its description, or ask the user. Once the user allowed it, sampling it works. Say so in the chat.',
    'Never propose a tool marked destructive, or an unmarked tool whose name does not read like a lookup.',
    'An API source (transport api) is an HTTP API Strukt calls itself, with one tool, fetch. Its args take only { query: { name: value } } for plain query values, like a range: {{now-var.range}}. Read where its rows are and their fields with mcp_discover first, then read it with "structured" at that path. Its sign-in is never yours to see or set.',
    'Prefer read.from "structured" when the tool returns structuredContent, "text-json" for JSON in text, "text-pattern" with named groups for plain text.',
    'read.from "model" (a small model turns the raw result into rows of the named fields) spends tokens each time the result changes. Use it only when the output is unstructured and no pattern can read it, and only after the user agreed to it in the chat: say it costs tokens and ask first. It is off unless they say yes.',
    'Widgets never overlap; x + w is at most 12.',
    'Survey the servers with dashboardBuilder_survey first: it reads every tool, groups the read tools by topic, samples them and suggests one view per piece of data and a few comparisons.',
    'Each piece of data appears once, in the one view that fits it best: a count as a stat, a series over time as a line, things with a state as a status list, a list as a list or table. Two widgets over the same call and fields are refused unless the second has repeat: true because the user asked for it.',
    'A comparison puts several sources (or one source at two times, with as) on one time axis: data.merge, bucket by day on time, groupBy _source, reduce count, and a line or bar with group { by: _source, y: count, labels }. Offer one when the dashboard has related sources: incidents vs issues opened, deploys vs incidents, opened vs closed, emails sent vs bounced.',
    'Propose a new dashboard with dashboardBuilder_build and a change with dashboardBuilder_change. Each shows the user a card; nothing is saved until they confirm.',
  ],
} as const;

export function createDashboardBuilder(deps: DashboardBuilderDeps) {
  const now = deps.now ?? Date.now;

  async function sampleOne(
    projectId: string | null,
    source: DashboardSource,
    vars: Record<string, string | number | boolean> = {},
  ): Promise<SourceSample & { all: DashboardRow[] }> {
    const out = await deps.dashboards.test({ projectId, source, vars });
    return {
      all: out.rows,
      rows: out.rows.slice(0, SAMPLE_ROWS),
      fields: sampledFields(out.rows),
      total: out.rows.length,
      truncated: out.truncated,
      error: out.error,
      refused: out.refused === true,
      unmarked: out.unmarked === true,
    };
  }

  const invalid = (what: string, lines: string[]): never => {
    throw new StruktError(
      'INVALID_INPUT',
      `${what}:\n${lines.map((l) => `- ${l}`).join('\n')}\nFix these and propose it again; nothing was shown to the user.`,
      { details: { issues: lines } },
    );
  };

  /** Checks a spec, samples each source once and works out each widget's rows. */
  async function planOf(
    projectId: string | null,
    spec: DashboardSpec,
    /** For a change: only repeats that involve these widgets are problems. */
    touched?: ReadonlySet<string>,
  ): Promise<DashboardPlanPreview> {
    const calls: PlannedCall[] = [];
    const rowsBySource: Record<string, DashboardRow[]> = {};
    /** Every sampled row per source, for checking the fields widgets name. */
    const allRows: Record<string, DashboardRow[]> = {};
    const unsampled = new Set<string>();
    const problems: string[] = [];
    const seen = new Map<string, number>();
    for (const [id, source] of Object.entries(spec.sources)) {
      const sample = await sampleOne(projectId, source, spec.vars);
      const asksFirst = sample.refused && sample.unmarked && !!source.tool && looksLikeLookup(source.tool);
      if (asksFirst) {
        // Not sampled: it waits for the user's allow on the dashboard.
      } else if (sample.refused && sample.unmarked)
        problems.push(
          `sources.${id}: ${source.tool} isn't marked read-only and its name doesn't read like a lookup, so refresh never calls it`,
        );
      else if (sample.refused)
        problems.push(`sources.${id}: ${sample.error ?? 'refresh would never make this call'}`);
      else if (sample.error) problems.push(`sources.${id}: the sample call failed: ${sample.error}`);
      const intervalMs = refreshMs(source.refresh ?? spec.refresh);
      const perHour = Math.round((3_600_000 / intervalMs) * 10) / 10;
      // Identical calls run once per interval, as the daemon does.
      const key = stableJson({ s: source.server, t: source.tool, r: source.resource, a: source.args });
      seen.set(key, Math.min(seen.get(key) ?? Infinity, intervalMs));
      rowsBySource[id] = sample.rows;
      allRows[id] = sample.all;
      if (asksFirst || sample.error) unsampled.add(id);
      calls.push({
        id,
        server: source.server,
        tool: source.tool ?? null,
        resource: source.resource ?? null,
        args: source.args,
        read: source.read,
        link: source.link ?? null,
        intervalMs,
        callsPerHour: perHour,
        rows: sample.rows,
        total: sample.total,
        fields: sample.fields,
        ...(asksFirst ? { asksFirst: true as const } : {}),
      });
    }
    const used = new Set<string>();
    for (const w of spec.widgets) {
      if (isStaticWidgetKind(w.type)) continue;
      const d = (w as { data: WidgetData }).data;
      for (const s of [d.source, ...(d.merge ?? []).map((m) => m.source), d.join?.source]) if (s) used.add(s);
    }
    for (const id of Object.keys(spec.sources))
      if (!used.has(id)) problems.push(`sources.${id}: no widget reads it; remove it`);
    // Never chart a field the data doesn't have (step 2): every field a widget names must be in
    // the rows sampled just now.
    if (!problems.length) problems.push(...fieldProblems(spec, allRows, unsampled));
    // One view per piece of data (UF-016).
    problems.push(...duplicateViews(spec, touched).map((d) => d.problem));
    if (problems.length) invalid('The dashboard can’t be proposed', problems);
    const callsPerHour = [...seen.values()].reduce((sum, ms) => sum + 3_600_000 / ms, 0);
    const sampledAt = now();
    keepSamples(
      sampleKey(projectId, spec),
      Object.fromEntries(Object.entries(allRows).filter(([id]) => !unsampled.has(id))),
      sampledAt,
    );
    const results: Record<string, WidgetResult> = {};
    for (const w of spec.widgets) {
      if (isStaticWidgetKind(w.type)) continue;
      try {
        const out = transform(bindDataVars((w as { data: WidgetData }).data, spec.vars), rowsBySource);
        results[w.id] = { rows: out.rows, updatedAt: sampledAt };
      } catch {
        results[w.id] = { rows: [], error: 'This widget’s data could not be worked out' };
      }
    }
    return {
      projectId,
      spec,
      calls,
      results,
      callsPerHour: Math.round(callsPerHour * 10) / 10,
      sampledAt,
    };
  }

  function parseSpec(raw: unknown): DashboardSpec {
    const parsed = DashboardSpecSchema.safeParse(raw);
    if (!parsed.success) return invalid('The dashboard spec isn’t valid', issueLines(parsed.error));
    return parsed.data as DashboardSpec;
  }

  function current(projectId: string | null, dashboardId: string): DashboardSpec {
    const spec = deps.files.get(projectId, dashboardId);
    if (!spec)
      throw new StruktError(
        'NOT_FOUND',
        `There is no dashboard called ${dashboardId} ${projectId === null ? 'in Home' : 'in this project'}.`,
      );
    return spec;
  }

  function changed(input: z.input<typeof ChangeDashboardInput>) {
    const { projectId, dashboardId, ...rest } = ChangeDashboardInput.parse(input);
    const before = current(projectId, dashboardId);
    const out = applyDashboardChange(before, rest);
    if (!out.ok) return invalid('The change can’t be proposed', out.errors);
    if (out.spec.id !== dashboardId) return invalid('The change can’t be proposed', ['id: keep the id']);
    const diff = diffDashboards(before, out.spec);
    if (isEmptyDiff(diff)) return invalid('The change can’t be proposed', ['it changes nothing']);
    return { projectId, dashboardId, before, after: out.spec, diff };
  }

  /**
   * A dashboard you just confirmed shows data at once (UF-018): the rows its card was drawn
   * from, then a refresh in the background replaces them. Nothing here holds up the save.
   */
  async function showAtOnce(projectId: string | null, spec: DashboardSpec, dashboardId: string) {
    const key = sampleKey(projectId, spec);
    const kept = recentSamples.get(key);
    if (kept && now() - kept.at <= SAMPLE_KEEP_MS && deps.dashboards.seed) {
      try {
        await deps.dashboards.seed({ projectId, dashboardId, rows: kept.rows, sampledAt: kept.at });
      } catch {
        // The refresh below fetches them instead.
      }
      recentSamples.delete(key);
    }
    deps.dashboards.refresh?.({ projectId, dashboardId }).catch(() => {
      // Offline or a source that can't refresh yet: its widgets say why, and the engine retries.
    });
  }

  /** Saves the spec, then approves its sources: the calls the card listed, nothing else. */
  async function saveAndApprove(
    projectId: string | null,
    spec: DashboardSpec,
    change = false,
  ): Promise<DashboardBuilt> {
    let saved: DashboardSpec | null = null;
    if (change && projectId !== null && deps.files.saveChange) {
      const out = await deps.files.saveChange(projectId, spec);
      saved = out.spec;
      // In a space: the main checkout's dashboard is as it was, so its calls stay as they are.
      if (out.space)
        return {
          projectId,
          dashboardId: out.spec.id,
          title: out.spec.title,
          path: `dashboards/${out.spec.id}.json`,
          approved: [],
          refused: [],
          space: out.space,
        };
    }
    saved ??= deps.files.save(projectId, spec);
    const approval = await deps.dashboards.approve({ projectId, dashboardId: saved.id });
    await showAtOnce(projectId, spec, saved.id);
    return {
      projectId,
      dashboardId: saved.id,
      title: saved.title,
      path: `dashboards/${saved.id}.json`,
      approved: approval.approved,
      refused: approval.refused,
      ...(approval.waiting?.length ? { waiting: approval.waiting } : {}),
    };
  }

  return {
    /** The widget catalog, the spec's shape and the builder's rules, for the agent. */
    catalog() {
      return { ...widgetCatalogForAgent(), spec: SPEC_GUIDE };
    },

    /**
     * Every tool of the servers, grouped by what it reads; the read-only ones that need no
     * arguments sampled once each (at most MAX_SURVEY_SAMPLES), with one suggested view per
     * piece of data and a few comparisons. Saves nothing and calls no tool that isn't read-only.
     */
    async survey(input: z.input<typeof SurveyServersInput>): Promise<DashboardSurvey> {
      const { projectId, servers } = SurveyServersInput.parse(input);
      if (!deps.dashboards.tools) throw new StruktError('UNAVAILABLE', 'Surveying servers needs the engine.');
      const out: DashboardSurvey = { servers: [], comparisons: [], notSampled: [], rules: SURVEY_RULES };
      const data: SurveyedData[] = [];
      const ids = new Set<string>();
      const idOf = (server: string, tool: string) => {
        const base =
          tool
            .toLowerCase()
            .replace(/^(list|get|search|find|fetch|query|show)[_-]?/, '')
            .replace(/[^a-z0-9]+/g, '-')
            .replace(/^-+|-+$/g, '')
            .slice(0, 40) || 'data';
        let id = servers.length > 1 && ids.has(base) ? `${server.slice(0, 7)}-${base}` : base;
        for (let n = 2; ids.has(id); n++) id = `${base}-${n}`;
        ids.add(id);
        return id;
      };
      let budget = MAX_SURVEY_SAMPLES;
      for (const { server, project } of servers) {
        const tools = await deps.dashboards.tools({
          projectId: projectId ?? project ?? null,
          serverId: server,
        });
        const topics = topicsOf(tools.map((t) => t.name));
        const groups = new Map<string, SurveyTool[]>();
        for (const t of tools) {
          const use = toolUse(t);
          if (use === 'skip') continue;
          const entry: SurveyTool = {
            tool: t.name,
            description: t.description?.slice(0, 200) ?? null,
            use,
            ...(use === 'needs-args' ? { needs: requiredArgs(t) } : {}),
          };
          if (use === 'sample') {
            if (budget <= 0) out.notSampled.push(`${server}/${t.name}`);
            else {
              budget--;
              const probe: DashboardSource = {
                ...(projectId === null && project ? { project } : {}),
                server,
                tool: t.name,
                args: {},
                read: { from: 'structured', path: '$' },
              };
              const sample = await deps.dashboards.test({ projectId, source: probe, raw: true });
              const read = sample.raw ? rowsFromRaw(sample.raw, t.name) : null;
              if (!read) entry.error = sample.error ?? 'Its result is plain text: read it with a pattern.';
              else {
                const id = idOf(server, t.name);
                const fields = sampledFields(read.rows);
                const label =
                  topics[t.name]!.replace(/^./, (c) => c.toUpperCase()) +
                  (/s$/.test(topics[t.name]!) ? '' : 's');
                entry.sourceId = id;
                entry.source = { ...probe, read: read.read };
                entry.rows = read.rows.length;
                entry.fields = fields;
                entry.view = suggestView(id, label, read.rows, fields);
                if (read.rows.length)
                  data.push({
                    id,
                    source: entry.source,
                    what: `${t.name} ${topics[t.name]}`,
                    label,
                    rows: read.rows,
                    fields,
                  });
              }
            }
          }
          const topic = topics[t.name] ?? t.name;
          groups.set(topic, [...(groups.get(topic) ?? []), entry]);
        }
        out.servers.push({
          server,
          project: project ?? null,
          groups: [...groups.entries()].map(([topic, list]) => ({ topic, tools: list })),
        });
      }
      out.comparisons = suggestComparisons(data);
      return out;
    },

    /** One read-only call, once, to see its rows. Saves nothing; any other tool is refused. */
    async sample(input: z.input<typeof SampleSourceInput>): Promise<SourceSample> {
      const { projectId, source, vars } = SampleSourceInput.parse(input);
      const parsed = SourceSchema.safeParse(source);
      if (!parsed.success) return invalid('That source isn’t valid', issueLines(parsed.error, 'source'));
      const { all: _all, ...sample } = await sampleOne(projectId, parsed.data, vars);
      return sample;
    },

    /** Checks and samples a proposed dashboard (the Dashboard plan card's content). */
    async preview(input: z.input<typeof ProposeDashboardInput>): Promise<DashboardPlanPreview> {
      const { projectId, spec: raw } = ProposeDashboardInput.parse(input);
      const spec = parseSpec(raw);
      if (deps.files.get(projectId, spec.id))
        invalid('The dashboard can’t be proposed', [
          `id: a dashboard called ${spec.id} already exists; change it with dashboardBuilder_change, or pick another id`,
        ]);
      return planOf(projectId, spec);
    },

    /** Checks and samples a proposed change (the change card: a diff of widgets). */
    async previewChange(input: z.input<typeof ChangeDashboardInput>): Promise<DashboardChangePreview> {
      const c = changed(input);
      const touched = new Set([...c.diff.added.map((w) => w.id), ...c.diff.changed.map((w) => w.after.id)]);
      const plan = await planOf(c.projectId, c.after, touched);
      return { ...plan, dashboardId: c.dashboardId, before: c.before, diff: c.diff };
    },

    /** You confirmed the plan card: saves the dashboard and approves its calls. */
    async build(input: z.input<typeof ProposeDashboardInput>): Promise<DashboardBuilt> {
      const { projectId, spec: raw } = ProposeDashboardInput.parse(input);
      const spec = parseSpec(raw);
      if (deps.files.get(projectId, spec.id))
        throw new StruktError('CONFLICT', `A dashboard called ${spec.id} already exists.`);
      return saveAndApprove(projectId, spec);
    },

    /** You confirmed the change card: applies the change to the dashboard as it is now. */
    async change(input: z.input<typeof ChangeDashboardInput>): Promise<DashboardBuilt> {
      const c = changed(input);
      return saveAndApprove(c.projectId, c.after, true);
    },
  };
}
export type DashboardBuilder = ReturnType<typeof createDashboardBuilder>;
