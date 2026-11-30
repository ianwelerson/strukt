// Building and changing dashboards with AI: Strukt's builder (core/dashboards/builder.ts, D18.7)
// unchanged, with Claude Code or Codex as the agent. The plugin starts the agent in the project's
// workspace with Strukt's builder tools (an MCP server, dash-mcp.mjs, that reaches this worker over
// a Unix socket). The agent surveys the servers, samples read-only calls and proposes a plan;
// Strukt checks every field against the sampled rows before you see anything. Building or changing
// shows a plan card in Orca and waits for you: Build it, Change the plan (your note goes back to
// the agent), or Not now. Nothing is saved or allowed to refresh before you confirm.
import { randomUUID } from 'node:crypto';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { OrcaWorkerApi } from 'orca/worker';
import { z } from 'zod';
import {
  ChangeDashboardInput,
  createDashboardBuilder,
  ProposeDashboardInput,
  SampleSourceInput,
  SurveyServersInput,
  type DashboardBuilderDeps,
  type DashboardSurvey,
} from '@strukt/core/dashboards/builder';
import { sourcesOf } from '@strukt/core/dashboards/transforms';
import type {
  DashboardBuilt,
  DashboardChangePreview,
  DashboardPlanPreview,
  DashboardSource,
  DashboardSpec,
  WidgetResult,
} from '@strukt/shared';
import { addMcpServer } from '@strukt/orca-shared/agent-launch';
import { serveSocket } from '@strukt/orca-shared/socket';
import { notReadyReason } from '../protocol';
import type { AiOtherData, AiPick, AiSessionView, ConnectionView } from '../protocol';
import { askedFor, losses } from './keep';

type Orca = OrcaWorkerApi;

/** The builder's tools as the agent sees them: Strukt's names and words (packages/api dashboardBuilder.ts). */
const ASKED = z
  .string()
  .max(300)
  .optional()
  .describe(
    'Only when the user asked to remove something: their own words asking for it, quoted exactly. Without it, a plan that removes or drops anything is refused.',
  );

const TOOLS = [
  {
    name: 'dashboardBuilder_current',
    description:
      'The dashboard as it is now, as JSON (for a change), or the last plan the user saw (for a new dashboard you revise). Read it before you change anything: start each replaced widget or source from its current JSON and change only what the user asked.',
    input: z.strictObject({}),
  },
  {
    name: 'dashboardBuilder_catalog',
    description:
      'Shows the widgets a dashboard can use with their props, the spec’s shape and the rules for building one. Read it first.',
    input: z.strictObject({}),
  },
  {
    name: 'dashboardBuilder_survey',
    description:
      'Lists every tool of the servers grouped by what it reads, samples the read-only ones that need no arguments once each, and suggests one view per piece of data and a few comparisons. Saves nothing.',
    input: SurveyServersInput.omit({ projectId: true }),
  },
  {
    name: 'dashboardBuilder_sample',
    description:
      'Runs one read-only MCP call once and shows its first rows as the source reads them. Saves nothing. A tool marked destructive is refused, and one not marked read-only unless the user allowed that exact call on a dashboard.',
    input: SampleSourceInput.omit({ projectId: true }),
  },
  {
    name: 'dashboardBuilder_preview',
    description:
      'Checks a whole dashboard spec, samples each source once and works out each widget’s rows. Saves nothing. Fix every problem it lists before you build.',
    input: ProposeDashboardInput.omit({ projectId: true }),
  },
  {
    name: 'dashboardBuilder_previewChange',
    description:
      'Applies a change to a dashboard without saving it and shows the widgets it adds, removes and changes, sampled once.',
    input: ChangeDashboardInput.omit({ projectId: true }).extend({ removalsAskedFor: ASKED }),
  },
  {
    name: 'dashboardBuilder_build',
    description:
      'Shows the user the dashboard plan (the dashboard drawn on the rows sampled just now, and its exact calls) and waits for them. They build it, ask for changes (you get their note) or say not now. Saved in the repo’s .strukt/dashboards only when they build it. A revised plan keeps everything of the last one the user didn’t ask to remove.',
    input: ProposeDashboardInput.omit({ projectId: true }).extend({ removalsAskedFor: ASKED }),
  },
  {
    name: 'dashboardBuilder_change',
    description:
      'Shows the user the change (widgets added, changed and removed, drawn on sampled rows) and waits for them. Applied only when they confirm it. Otherwise you get their note. Keeps everything the user didn’t ask to remove.',
    input: ChangeDashboardInput.omit({ projectId: true }).extend({ removalsAskedFor: ASKED }),
  },
] as const;

const MAX_WAIT_MS = 30 * 60_000;
/** A change in a few words, for the conversation. */
function changeWords(p: DashboardChangePreview): string {
  const d = p.diff as { added: unknown[]; changed: unknown[]; removed: unknown[] };
  const parts = [
    d.added.length && `adds ${d.added.length}`,
    d.changed.length && `changes ${d.changed.length}`,
    d.removed.length && `removes ${d.removed.length}`,
  ].filter(Boolean);
  return `A change that ${parts.length ? `${parts.join(', ')} widget${d.added.length + d.changed.length + d.removed.length === 1 ? '' : 's'}` : 'adjusts the dashboard'}, drawn on rows sampled just now.`;
}
/** One shell word, single-quoted. */
const shq = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

interface Session {
  id: string;
  projectId: string;
  projectName: string;
  workspaceId: string;
  agent: string;
  goal: string;
  /** Changing an existing dashboard, by id. */
  dashboardId: string | null;
  startedAt: number;
  status: AiSessionView['status'];
  note: string | null;
  plan:
    | { kind: 'new'; preview: DashboardPlanPreview; input: unknown }
    | { kind: 'change'; preview: DashboardChangePreview; input: unknown }
    | null;
  built: DashboardBuilt | null;
  /** The agent's tool call waiting for your answer on the plan card. */
  answer?: (a: { decision: 'build' | 'change' | 'dismiss'; note?: string }) => void;
  lastTool: string | null;
  /** The agent's terminal, to show it and to resend the first message. */
  terminalId?: string;
  prompt?: string;
  /** The first message was sent again once (Orca's launch can lose it behind a question). */
  resent?: boolean;
  /** The agent waits on you in its terminal (Orca's blocked state). */
  needsYou?: boolean;
  /** The last plan's spec the user saw, to keep what they didn't ask to remove when it's revised. */
  lastSpec?: unknown;
  /** What the shown plan removes, and the user's words asking for it. */
  removes?: { items: string[]; asked: string } | null;
  /** When it was built: a built one leaves the panel's list after a while. */
  builtAt?: number;
  /** The conversation as the page shows it: what you asked, your notes, and each plan. */
  history: { at: number; who: 'you' | 'plan' | 'done'; text: string }[];
  /**
   * The plan waits on its card, but the agent's tool call ended (the worker restarted). Build it
   * applies the stored plan, and Ask for changes goes to the agent in its terminal.
   */
  detached?: boolean;
  /** What the agent's last survey found: the charts and data the page offers beside the plan. */
  survey?: DashboardSurvey;
  /** Each extra chart drawn once on its own sampled rows, by pick id. */
  pickRows?: Record<string, { result: WidgetResult | null; error?: string }>;
}

/** An extra chart the survey suggested: one view of one tool, or a comparison of several. */
interface PickDef {
  id: string;
  label: string;
  why: string;
  kind: 'view' | 'comparison';
  sources: Record<string, DashboardSource>;
  widget: Record<string, unknown>;
}

/** One call, as a key: two sources that make the same call are the same data. */
const callKey = (s: DashboardSource) => JSON.stringify([s.server, s.tool ?? s.resource ?? '', s.args ?? {}]);

/** The calls each widget of a spec reads, by widget. */
function widgetCalls(spec: DashboardSpec): Set<string>[] {
  return spec.widgets.map((w) => {
    const data = (w as { data?: Parameters<typeof sourcesOf>[0] }).data;
    const ids = data ? sourcesOf(data) : [];
    return new Set(ids.flatMap((id) => (spec.sources[id] ? [callKey(spec.sources[id]!)] : [])));
  });
}

/**
 * The extra charts for a plan, best first: the survey's view of each piece of data the plan
 * doesn't show yet, in the survey's order (by topic), then its comparisons.
 */
function picksFor(survey: DashboardSurvey | undefined, spec: DashboardSpec): PickDef[] {
  if (!survey) return [];
  const used = widgetCalls(spec);
  const inPlan = new Set(used.flatMap((u) => [...u]));
  const bySource = new Map<string, DashboardSource>();
  const out: PickDef[] = [];
  for (const server of survey.servers)
    for (const g of server.groups)
      for (const t of g.tools) {
        if (!t.sourceId || !t.source) continue;
        bySource.set(t.sourceId, t.source);
        if (t.view && !inPlan.has(callKey(t.source)))
          out.push({
            id: `v-${t.sourceId}`,
            label: t.view.label,
            why: t.view.why,
            kind: 'view',
            sources: { [t.sourceId]: t.source },
            widget: t.view.widget as Record<string, unknown>,
          });
      }
  survey.comparisons.forEach((c, i) => {
    const sources = c.sources.flatMap((id) => (bySource.has(id) ? [[id, bySource.get(id)!] as const] : []));
    if (sources.length !== c.sources.length) return;
    const keys = new Set(sources.map(([, s]) => callKey(s)));
    if (used.some((u) => u.size === keys.size && [...keys].every((k) => u.has(k)))) return;
    out.push({
      id: `c-${i}`,
      label: c.title,
      why: c.why,
      kind: 'comparison',
      sources: Object.fromEntries(sources),
      widget: c.widget as Record<string, unknown>,
    });
  });
  return out;
}

/** Data the survey found that no chart shows: tools with no view, or that need arguments first. */
function otherDataFor(
  survey: DashboardSurvey | undefined,
  spec: DashboardSpec,
  picks: PickDef[],
): AiOtherData[] {
  if (!survey) return [];
  const shown = new Set([
    ...Object.values(spec.sources).map((s) => `${s.server}:${s.tool ?? s.resource ?? ''}`),
    ...picks.flatMap((p) => Object.values(p.sources).map((s) => `${s.server}:${s.tool ?? s.resource ?? ''}`)),
  ]);
  const out: AiOtherData[] = [];
  for (const server of survey.servers)
    for (const g of server.groups)
      for (const t of g.tools) {
        const key = `${server.server}:${t.tool}`;
        if (shown.has(key) || t.use === 'skip' || t.use === 'reference') continue;
        if (t.view && t.use === 'sample') continue;
        out.push({
          key,
          server: server.server,
          tool: t.tool,
          topic: g.topic,
          description: t.description?.slice(0, 160) ?? null,
          fields: (t.fields ?? []).map((f) => f.path).slice(0, 8),
          needs: t.needs ?? [],
        });
      }
  return out;
}

/** A unique id in a spec's widgets or sources, from a label. */
function freeId(taken: Set<string>, label: string): string {
  const base =
    label
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 40) || 'widget';
  let id = base;
  for (let n = 2; taken.has(id); n++) id = `${base}-${n}`;
  taken.add(id);
  return id;
}

/**
 * The plan with your picks: the widgets you removed go (with sources nothing else reads), and each
 * chart you added comes in with its sources, laid out after the others, row by row.
 */
export function editSpec(spec: DashboardSpec, remove: string[], add: PickDef[]): DashboardSpec {
  const next = structuredClone(spec) as DashboardSpec;
  next.widgets = next.widgets.filter((w) => !remove.includes(w.id));
  const widgetIds = new Set(next.widgets.map((w) => w.id));
  const sourceIds = new Set(Object.keys(next.sources));
  let y = next.widgets.reduce((m, w) => Math.max(m, w.y + w.h), 0);
  let x = 0;
  let rowH = 0;
  for (const p of add) {
    const rename = new Map<string, string>();
    for (const [id, src] of Object.entries(p.sources)) {
      const same = Object.entries(next.sources).find(([, s]) => callKey(s) === callKey(src));
      if (same) rename.set(id, same[0]);
      else {
        const nid = sourceIds.has(id) ? freeId(sourceIds, id) : (sourceIds.add(id), id);
        next.sources[nid] = src;
        rename.set(id, nid);
      }
    }
    const widget = JSON.parse(
      JSON.stringify(p.widget).replace(/"(source)":"([^"]+)"/g, (m, k, v) =>
        rename.has(v) ? `"${k}":"${rename.get(v)}"` : m,
      ),
    ) as { w?: number; h?: number };
    const w = Math.min(12, Math.max(1, widget.w ?? 4));
    const h = Math.max(1, widget.h ?? 3);
    if (x + w > 12) {
      y += rowH;
      x = 0;
      rowH = 0;
    }
    next.widgets.push({
      ...widget,
      id: freeId(widgetIds, p.label),
      x,
      y,
      w,
      h,
    } as DashboardSpec['widgets'][number]);
    x += w;
    rowH = Math.max(rowH, h);
  }
  const read = new Set(
    next.widgets.flatMap((w) => {
      const data = (w as { data?: Parameters<typeof sourcesOf>[0] }).data;
      return data ? sourcesOf(data) : [];
    }),
  );
  for (const id of Object.keys(next.sources)) if (!read.has(id)) delete next.sources[id];
  return next;
}

/** Sessions kept on disk: what a restarted worker reopens. Built ones go after a day. */
const KEEP_BUILT_MS = 24 * 60 * 60_000;

export interface AiDeps {
  orca: Orca;
  log: (m: string) => void;
  changed: () => void;
  dataDir: string;
  pluginRoot: string;
  service: DashboardBuilderDeps;
  projectById: (id: string) => Promise<{ id: string; name: string; path: string }>;
  /** Opens a dashboard file of a project in Orca's editor area. */
  openFile: (projectId: string, file: string) => Promise<{ opened: boolean; message: string }>;
  /** Opens the build view of a session in Orca's editor area. */
  openSession: (projectId: string, sessionId: string) => Promise<{ opened: boolean; message: string }>;
  /** The connections a project has, by id and title, for the agent's first message. */
  servers: (
    projectId: string,
  ) => Promise<{ id: string; title: string; usable: boolean; status: ConnectionView['status'] }[]>;
}

export function createAi(deps: AiDeps) {
  const { orca, log, changed } = deps;
  const builder = createDashboardBuilder(deps.service);
  const sessions = new Map<string, Session>();
  /** Timers that end a build nobody reached, cleared when the worker stops. */
  const timers = new Set<ReturnType<typeof setTimeout>>();
  /** Launches this plugin asked for, by workspace, so the hook adds the builder only to those. */
  const launching = new Map<string, { sessionId: string; at: number; path: string; prompt: string }>();
  /**
   * The pending launch for a workspace. Orca's hook can name a workspace differently from its
   * list (`<projectId>::<folder>` for a folder workspace), so the folder counts as well as the id.
   */
  const pendingFor = (workspaceId: string) => {
    const byId = launching.get(workspaceId);
    if (byId) return { key: workspaceId, ...byId };
    for (const [key, v] of launching)
      if (workspaceId === v.path || workspaceId.endsWith(`::${v.path}`)) return { key, ...v };
    return null;
  };
  const SOCKET = join(deps.dataDir, 'builder.sock');
  const schemas = TOOLS.map((t) => ({
    name: t.name,
    description: t.description,
    inputSchema: z.toJSONSchema(t.input),
  }));

  /** The page's extra charts and other data for a new dashboard's plan. */
  function extras(s: Session): Pick<AiSessionView, 'picks' | 'otherData'> {
    if (s.plan?.kind !== 'new' || s.status !== 'plan') return { picks: [], otherData: [] };
    const spec = s.plan.preview.spec;
    const picks = picksFor(s.survey, spec);
    return {
      picks: picks.map((p): AiPick => {
        const rows = s.pickRows?.[p.id];
        return {
          id: p.id,
          label: p.label,
          why: p.why,
          kind: p.kind,
          widget: { ...p.widget, id: p.id, x: 0, y: 0 } as AiPick['widget'],
          result: rows?.result ?? null,
          ...(rows?.error ? { error: rows.error } : {}),
        };
      }),
      otherData: otherDataFor(s.survey, spec, picks),
    };
  }

  /** A pick alone in a dashboard of its own, for checking and drawing it on sampled rows. */
  const pickSpec = (s: Session, p: PickDef) => ({
    version: 1,
    id: `strukt-pick-${s.id.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
    title: p.label,
    sources: p.sources,
    widgets: [
      { ...p.widget, id: p.id, x: 0, y: 0, w: (p.widget.w as number) ?? 4, h: (p.widget.h as number) ?? 3 },
    ],
  });

  /** Draws each extra chart once, in the background, one call at a time. */
  async function fillPicks(s: Session) {
    if (s.plan?.kind !== 'new') return;
    for (const p of picksFor(s.survey, s.plan.preview.spec)) {
      if (s.status !== 'plan') return;
      if (s.pickRows?.[p.id]) continue;
      let row: { result: WidgetResult | null; error?: string };
      try {
        const preview = await builder.preview({ projectId: s.projectId, spec: pickSpec(s, p) });
        row = { result: preview.results[p.id] ?? null };
      } catch (e) {
        row = { result: null, error: (e as Error).message.slice(0, 200) };
      }
      set(s, { pickRows: { ...s.pickRows, [p.id]: row } });
    }
  }

  const view = (s: Session): AiSessionView => ({
    id: s.id,
    projectId: s.projectId,
    projectName: s.projectName,
    goal: s.goal,
    agent: s.agent,
    dashboardId: s.dashboardId,
    startedAt: s.startedAt,
    status: s.status,
    note: s.note,
    lastTool: s.lastTool,
    needsYou: Boolean(s.needsYou),
    removes: s.removes ?? null,
    history: s.history,
    plan: s.plan ? { kind: s.plan.kind, preview: s.plan.preview } : null,
    ...extras(s),
    built: s.built
      ? {
          dashboardId: s.built.dashboardId,
          title: s.built.title,
          path: `.strukt/${s.built.path}`,
          approved: s.built.approved.length,
          waiting: s.built.waiting?.length ?? 0,
          refused: s.built.refused.map((r) => `${r.source}: ${r.reason}`),
        }
      : null,
  });
  // ------------------------------------------------------------------ kept across restarts
  const STATE = join(deps.dataDir, 'sessions.json');
  let saveTimer: ReturnType<typeof setTimeout> | null = null;
  const saveNow = () => {
    saveTimer = null;
    const keep = [...sessions.values()]
      .filter(
        (s) =>
          s.status !== 'closed' && !(s.status === 'built' && Date.now() - (s.builtAt ?? 0) > KEEP_BUILT_MS),
      )
      .map(({ answer: _answer, ...rest }) => rest);
    try {
      writeFileSync(`${STATE}.tmp`, JSON.stringify(keep));
      renameSync(`${STATE}.tmp`, STATE);
    } catch (e) {
      log(`save build sessions: ${(e as Error).message}`);
    }
  };
  const save = () => {
    if (!saveTimer) saveTimer = setTimeout(saveNow, 200);
  };
  try {
    for (const raw of JSON.parse(readFileSync(STATE, 'utf8')) as Session[]) {
      // A plan that waited when the worker stopped waits on its card again, without the agent's call.
      sessions.set(raw.id, raw.status === 'plan' ? { ...raw, detached: true } : raw);
    }
    if (sessions.size) log(`reopened ${sessions.size} build session${sessions.size === 1 ? '' : 's'}`);
  } catch {
    // No sessions kept yet.
  }

  /**
   * The agent's state, from Orca. Blocked asks for a permission, waiting asks a question (Claude's
   * own picker): both are yours to answer in its terminal.
   */
  const applyAgentState = (s: Session, state: string) => {
    if (s.status !== 'starting' && s.status !== 'working') return;
    if (state === 'blocked' || state === 'waiting') return set(s, { needsYou: true });
    if (s.needsYou) set(s, { needsYou: false });
  };
  // Orca reports an agent's state only when it changes: after a restart, ask once for the agents
  // of the sessions still running, so one already waiting on you says so.
  queueMicrotask(() => {
    for (const s of sessions.values()) {
      if (!s.terminalId || (s.status !== 'starting' && s.status !== 'working')) continue;
      void orca.host
        .call('agents.list', { workspaceId: s.workspaceId })
        .then(({ agents }) => {
          const agent = agents.find((a) => a.terminalId === s.terminalId);
          if (agent) applyAgentState(s, agent.state);
        })
        .catch(() => undefined);
    }
  });

  const set = (s: Session, p: Partial<Session>) => {
    Object.assign(s, p);
    save();
    changed();
  };

  /** Text into the agent's terminal, between turns, for a session whose tool call ended. */
  const tellAgent = async (s: Session, text: string) => {
    if (!s.terminalId) return false;
    const r = await orca.host
      .call('terminal.sendText', { terminalId: s.terminalId, text, enter: true })
      .catch(() => ({ accepted: false }));
    return r.accepted;
  };

  /** One tool call from the agent's MCP server. */
  async function call(sessionId: string, name: string, args: Record<string, unknown>): Promise<unknown> {
    const s = sessions.get(sessionId);
    if (!s) throw new Error('This build session is over. Ask the user to start Build with AI again.');
    if (s.status === 'closed' || s.status === 'built')
      throw new Error('The user closed this build. Stop here.');
    const { removalsAskedFor, ...rest } = args as { removalsAskedFor?: string };
    const input = { ...rest, projectId: s.projectId };
    const userWords = s.history.filter((h) => h.who === 'you').map((h) => h.text);
    /** A plan that loses what the user didn't ask to remove goes back to the agent with the list. */
    const keep = (before: unknown, after: unknown) => {
      const lost = losses(before, after);
      if (!lost.length) return null;
      if (askedFor(removalsAskedFor, userWords)) return { items: lost, asked: removalsAskedFor!.trim() };
      throw new Error(
        [
          `This plan removes things the user didn’t ask to remove: ${lost.join('; ')}.`,
          'Keep them: read dashboardBuilder_current and start each widget or source you replace from its current JSON, changing only what the user asked.',
          removalsAskedFor
            ? `"${removalsAskedFor}" isn’t in what the user wrote. Quote their exact words, or keep everything.`
            : 'If the user did ask for a removal, call again with removalsAskedFor set to their exact words asking for it.',
        ].join(' '),
      );
    };
    set(s, {
      lastTool: name,
      needsYou: false,
      ...(s.status === 'starting' ? { status: 'working' as const } : {}),
    });
    switch (name) {
      case 'dashboardBuilder_current':
        if (s.dashboardId) {
          const spec = deps.service.files.get(s.projectId, s.dashboardId);
          if (!spec) throw new Error(`There is no dashboard called ${s.dashboardId} in this project.`);
          return {
            dashboard: spec,
            note: 'Change only what the user asked. Everything else stays as it is.',
          };
        }
        return s.lastSpec
          ? {
              lastPlan: s.lastSpec,
              note: 'The plan the user saw last. Keep all of it except what they asked to change.',
            }
          : { lastPlan: null, note: 'Nothing yet: this is a new dashboard.' };
      case 'dashboardBuilder_catalog':
        return builder.catalog();
      case 'dashboardBuilder_survey': {
        const survey = await builder.survey(input as z.input<typeof SurveyServersInput>);
        // Kept for the page: what the plan doesn't show becomes More charts and Other data.
        set(s, { survey });
        return survey;
      }
      case 'dashboardBuilder_sample':
        return builder.sample(input as z.input<typeof SampleSourceInput>);
      case 'dashboardBuilder_preview':
        return builder.preview(input as z.input<typeof ProposeDashboardInput>);
      case 'dashboardBuilder_previewChange': {
        const p = await builder.previewChange(input as z.input<typeof ChangeDashboardInput>);
        const lost = losses(p.before, p.spec);
        return lost.length
          ? {
              ...p,
              wouldRemove: lost,
              note: 'The user didn’t ask for these removals unless their words say so: keep them, or pass removalsAskedFor with their words.',
            }
          : p;
      }
      case 'dashboardBuilder_build':
      case 'dashboardBuilder_change': {
        const isNew = name === 'dashboardBuilder_build';
        // Checked and sampled first: a plan with problems goes back to the agent, never to you.
        const preview = isNew
          ? await builder.preview(input as z.input<typeof ProposeDashboardInput>)
          : await builder.previewChange(input as z.input<typeof ChangeDashboardInput>);
        const removes = isNew
          ? s.lastSpec
            ? keep(s.lastSpec, (preview as DashboardPlanPreview).spec)
            : null
          : keep((preview as DashboardChangePreview).before, preview.spec);
        s.lastSpec = preview.spec;
        s.removes = removes;
        s.history.push({
          at: Date.now(),
          who: 'plan',
          text: isNew
            ? (() => {
                const n = (preview as DashboardPlanPreview).spec.widgets.length;
                return `A plan with ${n} widget${n === 1 ? '' : 's'}, drawn on rows sampled just now.`;
              })()
            : changeWords(preview as DashboardChangePreview),
        });
        set(s, {
          status: 'plan',
          detached: false,
          note: null,
          plan: isNew
            ? { kind: 'new', preview: preview as DashboardPlanPreview, input }
            : { kind: 'change', preview: preview as DashboardChangePreview, input },
        });
        void deps.openSession(s.projectId, s.id).catch(() => undefined);
        if (isNew) void fillPicks(s);
        const answer = await new Promise<{ decision: 'build' | 'change' | 'dismiss'; note?: string }>(
          (resolve) => {
            const t = setTimeout(
              () => resolve({ decision: 'dismiss', note: 'No answer in 30 minutes.' }),
              MAX_WAIT_MS,
            );
            s.answer = (a) => {
              clearTimeout(t);
              resolve(a);
            };
          },
        );
        s.answer = undefined;
        if ((answer.decision as string) === 'restart') {
          set(s, { detached: true });
          return {
            built: false,
            waiting: true,
            next: 'Strukt restarted. Your plan stays on the user’s card. Stop here and wait: Strukt writes their answer in this terminal.',
          };
        }
        if (answer.decision === 'build') {
          // The plan as it is now: your picks on the page change it after the agent proposed it.
          const current = s.plan?.input ?? input;
          const built = isNew
            ? await builder.build(current as z.input<typeof ProposeDashboardInput>)
            : await builder.change(current as z.input<typeof ChangeDashboardInput>);
          s.removes = null;
          s.history.push({ at: Date.now(), who: 'done', text: `Built and saved in .strukt/${built.path}.` });
          set(s, { status: 'built', built, plan: null, builtAt: Date.now() });
          await deps.openFile(s.projectId, `.strukt/${built.path}`).catch(() => undefined);
          return {
            built: true,
            ...built,
            next: 'Saved and open in Orca. Tell the user in one line what it shows, and that they commit the file to share it. Then stop.',
          };
        }
        if (answer.decision === 'change') {
          if (answer.note) s.history.push({ at: Date.now(), who: 'you', text: answer.note });
          set(s, { status: 'working', plan: null, note: answer.note ?? null });
          return {
            built: false,
            userWantsChanges: answer.note ?? 'The user wants a different plan. Ask what to change.',
            next: 'Change the plan as asked and call this tool again.',
          };
        }
        set(s, { status: 'closed', plan: null, note: answer.note ?? null });
        return { built: false, notNow: true, next: 'The user said not now. Stop here.' };
      }
      default:
        throw new Error(`No tool called ${name}.`);
    }
  }

  /** The user's answer to a plan whose agent call ended with a restart. */
  async function decideDetached(s: Session, decision: 'build' | 'change' | 'dismiss', note?: string) {
    const plan = s.plan!;
    if (decision === 'build') {
      // A fresh worker reads where the project is before it saves there.
      await deps.projectById(s.projectId);
      const built =
        plan.kind === 'new'
          ? await builder.build(plan.input as z.input<typeof ProposeDashboardInput>)
          : await builder.change(plan.input as z.input<typeof ChangeDashboardInput>);
      s.removes = null;
      s.history.push({ at: Date.now(), who: 'done', text: `Built and saved in .strukt/${built.path}.` });
      set(s, { status: 'built', built, plan: null, builtAt: Date.now(), detached: false });
      await deps.openFile(s.projectId, `.strukt/${built.path}`).catch(() => undefined);
      await tellAgent(
        s,
        'Strukt: the user built the dashboard from your plan. It is saved and open. Stop here.',
      );
      return;
    }
    if (note) s.history.push({ at: Date.now(), who: 'you', text: note });
    set(s, { status: 'working', plan: null, note: note ?? null, detached: false });
    const tool = plan.kind === 'new' ? 'dashboardBuilder_build' : 'dashboardBuilder_change';
    const sent = await tellAgent(
      s,
      `Strukt: the user wants changes to your plan: ${note?.trim() || 'ask them what to change'}. Change the plan and call ${tool} again.`,
    );
    if (!sent) set(s, { note: 'The agent’s terminal is gone. Start Build with AI again.' });
  }

  const server = serveSocket(
    SOCKET,
    async (req) => {
      const sessionId = String(req.sessionId ?? '');
      if (req.op === 'tools') return { tools: schemas };
      if (req.op === 'call')
        return call(sessionId, String(req.name), (req.args as Record<string, unknown>) ?? {});
      throw new Error('Unknown request.');
    },
    log,
  );

  /** The agent's first message: what to build, from which servers, and how Strukt wants it done. */
  function firstPrompt(s: Session, servers: { id: string; title: string; usable: boolean }[]): string {
    const usable = servers.filter((x) => x.usable);
    return [
      s.dashboardId
        ? `Change the dashboard "${s.dashboardId}" of ${s.projectName} with Strukt's dashboard builder tools (dashboardBuilder_*).`
        : `Build a dashboard for ${s.projectName} with Strukt's dashboard builder tools (dashboardBuilder_*).`,
      `What the user wants: ${s.goal.trim()}`,
      usable.length
        ? `The project's connections: ${usable.map((x) => `${x.id} (${x.title})`).join(', ')}.`
        : 'The project has no usable connections yet. Tell the user to add one in the Dashboards panel, then stop.',
      'Steps: read ' +
        (s.dashboardId ? 'dashboardBuilder_current and ' : '') +
        'dashboardBuilder_catalog, survey the servers you need, sample the calls you’ll use, check the spec with dashboardBuilder_preview, then show it with ' +
        (s.dashboardId ? 'dashboardBuilder_change' : 'dashboardBuilder_build') +
        '. Only use fields the samples have. Only read-only calls. Don’t write dashboard files yourself, and don’t edit any other file.',
      s.dashboardId
        ? 'Read dashboardBuilder_current first. Change only what the user asked: every other widget, source, var, control and setting stays exactly as it is. Remove something only when the user asked for it.'
        : 'When the user asks for changes to your plan, keep everything else of it as it was.',
      'Keep your messages short. Ask the user a short question only when you must.',
    ].join('\n\n');
  }

  return {
    socket: SOCKET,
    /** The hook: adds the builder's MCP server to agents this plugin starts, and to no other. */
    onLaunch<
      E extends { agent: string; workspaceId: string | null; command: string; env?: Record<string, string> },
    >(e: E): E | null {
      if (!e.workspaceId) return null;
      const pending = pendingFor(e.workspaceId);
      if (!pending || Date.now() - pending.at > 60_000) return null;
      launching.delete(pending.key);
      log(`builder tools and the task added to the ${e.agent} launch in ${pending.path}`);
      const command = addMcpServer(
        e.command,
        e.agent,
        'strukt-dashboards',
        {
          command: process.execPath,
          args: [join(deps.pluginRoot, 'mcp', 'dash-mcp.mjs')],
          env: {
            ELECTRON_RUN_AS_NODE: '1',
            STRUKT_DASH_SOCKET: SOCKET,
            STRUKT_DASH_SESSION: pending.sessionId,
          },
        },
        join(deps.dataDir, 'launch', pending.sessionId),
      );
      // The task goes on the command line (claude "…", codex "…"): the agent keeps it through any
      // question it asks first (like Claude's permissions warning) and starts on it once answered.
      // Orca's own prompt delivery can be lost behind such a question.
      // Right after the program's name: after a flag like --mcp-config, which takes several
      // values, the task would be read as one more config file.
      const m = command.match(/^(\s*\S+)(.*)$/s);
      return {
        ...e,
        command: m ? `${m[1]} ${shq(pending.prompt)}${m[2]}` : `${command} ${shq(pending.prompt)}`,
        // This agent works for the dashboard, not for the workspace's workflow: Strukt's own
        // hooks read this and leave its turns out of the workflow's phases.
        env: { ...e.env, STRUKT_TASK: 'dashboards' },
      };
    },

    async start(input: { projectId: string; goal: string; agent: string; dashboardId: string | null }) {
      if (input.agent !== 'claude' && input.agent !== 'codex') throw new Error('Pick Claude Code or Codex.');
      const p = await deps.projectById(input.projectId);
      const { workspaces } = await orca.host.call('workspace.list');
      const ws =
        workspaces.find((w) => w.projectId === p.id && w.path === p.path) ??
        workspaces.find((w) => w.projectId === p.id);
      if (!ws) throw new Error('Open the project in Orca first.');
      const s: Session = {
        id: `b_${randomUUID().slice(0, 8)}`,
        projectId: p.id,
        projectName: p.name,
        workspaceId: ws.id,
        agent: input.agent,
        goal: input.goal.slice(0, 2000),
        dashboardId: input.dashboardId,
        startedAt: Date.now(),
        status: 'starting',
        note: null,
        plan: null,
        built: null,
        lastTool: null,
        history: [{ at: Date.now(), who: 'you', text: input.goal.trim() }],
      };
      const servers = await deps.servers(p.id);
      // Nothing to read from: say so here instead of starting an agent that can only stop.
      const why = servers.some((x) => x.usable) ? null : notReadyReason(servers);
      if (why)
        throw new Error(
          why === 'none'
            ? `${p.name} has no data connections yet. Add an MCP server or an API in Connections, then build with AI.`
            : why === 'sign_in'
              ? `Sign in to ${p.name}'s connections first. Open Connections, click Sign in, then build with AI.`
              : `${p.name}'s connections need a secret before they can be read. Add it in Connections, then build with AI.`,
        );
      if (!input.goal.trim()) throw new Error('Say what the dashboard should show.');
      sessions.set(s.id, s);
      const prompt = firstPrompt(s, servers);
      launching.set(ws.id, { sessionId: s.id, at: Date.now(), path: ws.path, prompt });
      // An agent that never reaches the builder's tools (it didn't start, or it stopped) doesn't
      // leave the build waiting forever.
      const startTimer = setTimeout(() => {
        timers.delete(startTimer);
        if (s.status === 'starting')
          set(s, {
            status: 'closed',
            note: 'The agent didn’t reach Strukt’s builder tools within two minutes. Check its terminal, then try again.',
          });
      }, 120_000);
      timers.add(startTimer);
      s.prompt = prompt;
      try {
        await orca.host.call('workspace.open', { workspaceId: ws.id });
        const r = await orca.host.call('agent.launch', { workspaceId: ws.id, agent: input.agent });
        s.terminalId = r.terminalId;
      } catch (e) {
        launching.delete(ws.id);
        sessions.delete(s.id);
        throw e;
      }
      log(`build with AI ${s.id} in ${p.name} with ${input.agent}`);
      changed();
      await deps.openSession(p.id, s.id).catch(() => undefined);
      return { sessionId: s.id };
    },

    /**
     * The agent's state from Orca. Blocked or waiting: it asks you something in its terminal (the
     * first time, Claude asks to accept the permissions mode Orca starts it in; later, a question). Nothing is ever typed into the
     * agent's terminal: its task came with its command.
     */
    onAgentStatus(p: { terminalId?: string; state: string }) {
      const s = [...sessions.values()].find((x) => x.terminalId && x.terminalId === p.terminalId);
      if (s) applyAgentState(s, p.state);
    },
    /** Shows the agent's terminal. */
    async focus(id: string) {
      const s = sessions.get(id);
      if (!s?.terminalId) return { focused: false };
      await orca.host.call('terminal.focus', { terminalId: s.terminalId });
      return { focused: true };
    },
    get(id: string) {
      const s = sessions.get(id);
      return s ? view(s) : null;
    },
    /** Builds in progress, and ones built in the last 10 minutes (their row opens the dashboard). */
    list() {
      return [...sessions.values()]
        .filter(
          (s) =>
            s.status !== 'closed' && !(s.status === 'built' && Date.now() - (s.builtAt ?? 0) > 10 * 60_000),
        )
        .map(view);
    },
    /**
     * Your picks on a new dashboard's plan, without the agent: the charts you removed go, the ones
     * you added come in, and Strukt checks and samples the result like any plan. It becomes the
     * plan Build it saves, and the one the agent starts from if you ask it for more.
     */
    async edit(
      id: string,
      remove: string[],
      add: string[],
    ): Promise<{ ok: boolean; message: string | null }> {
      const s = sessions.get(id);
      if (!s || s.status !== 'plan' || s.plan?.kind !== 'new')
        return { ok: false, message: 'There is no plan to change here.' };
      const spec = s.plan.preview.spec;
      const picks = picksFor(s.survey, spec).filter((p) => add.includes(p.id));
      const next = editSpec(spec, remove, picks);
      if (!next.widgets.length)
        return { ok: false, message: 'Keep at least one chart, or cancel the build.' };
      try {
        const input = { projectId: s.projectId, spec: next };
        const preview = await builder.preview(input);
        const words = [
          ...spec.widgets
            .filter((w) => remove.includes(w.id))
            .map((w) => `removed ${(w.props as { label?: string } | undefined)?.label ?? w.id}`),
          ...picks.map((p) => `added ${p.label}`),
        ];
        s.lastSpec = preview.spec;
        if (words.length) s.history.push({ at: Date.now(), who: 'you', text: `You ${words.join(', ')}.` });
        set(s, { plan: { kind: 'new', preview, input } });
        return { ok: true, message: null };
      } catch (e) {
        return { ok: false, message: (e as Error).message };
      }
    },
    async decide(id: string, decision: 'build' | 'change' | 'dismiss', note?: string): Promise<void> {
      const s = sessions.get(id);
      if (!s) throw new Error('That build is over.');
      if (decision === 'dismiss') {
        // Cancel: the build ends, nothing is saved, and the agent's terminal (opened for this
        // build only) closes, so no agent keeps working on it.
        s.history.push({ at: Date.now(), who: 'done', text: 'You cancelled it. Nothing was saved.' });
        if (s.answer) s.answer({ decision: 'dismiss', note: 'You cancelled it.' });
        set(s, { status: 'closed', plan: null, note: 'You cancelled it.', needsYou: false });
        const t = s.terminalId;
        if (t)
          setTimeout(
            () =>
              void orca.host
                .call('terminal.close', { terminalId: t })
                .catch((e: Error) => log(`close the agent's terminal: ${e.message}`)),
            1500,
          );
        return;
      }
      if (s.answer) {
        s.answer({ decision, ...(note ? { note } : {}) });
        return;
      }
      if (s.status === 'plan' && s.plan) await decideDetached(s, decision, note);
    },
    async stop() {
      // The plan stays on its card: the agent is told to wait, and the next worker takes it back.
      for (const s of sessions.values()) if (s.answer) s.answer({ decision: 'restart' as never });
      if (saveTimer) clearTimeout(saveTimer);
      saveNow();
      for (const t of timers) clearTimeout(t);
      timers.clear();
      server.close();
    },
  };
}
