/**
 * The dashboard engine (D18.5): refreshes each dashboard's sources with read-only MCP calls and
 * no AI tokens, keeps the latest good rows in the database, and hands the UI a `WidgetResult`
 * per widget.
 *
 * Which calls may refresh: only a source you confirmed (`approve`), unchanged since (the hash of
 * its server, tool, arguments and the tool's definition still matches), whose tool the server
 * marks `readOnlyHint: true` and not `destructiveHint: true`, or that reads a resource (reading
 * changes nothing). A tool the server doesn't mark either way refreshes only after you allowed
 * that exact call on a card that says so (`allowUnmarked`); a changed call asks again. A tool
 * marked destructive is never called. Anything else is never called and its widgets say why.
 *
 * Reading with AI (ADR 0017): a source with `read.from: "model"` has a small model turn its raw
 * result into rows. It runs only when the raw result's hash changed since the rows were read,
 * and each run counts toward usage. Every other source spends no AI tokens.
 *
 * When: each source on its own interval (1m to 24h, default 5m), six times slower while you are
 * away, at most every 15 min in low-bandwidth mode, never while offline or while memory is
 * critical. Identical calls (the same server, tool and arguments, time templates aside) run once
 * for every dashboard that has them. Errors back off; a rate limit backs off its whole server.
 */
import { createHash } from 'node:crypto';
import {
  and,
  dashboardApprovals,
  dashboardHistory,
  dashboardSources,
  dashboardViews,
  eq,
  lte,
  type Database,
  type DashboardSourceRow,
  type Json,
} from '@strukt/db';
import type { CallRecorder } from '@strukt/providers';
import {
  bindDataVars,
  callSignal,
  controlAllows,
  deadline,
  isCallStopped,
  isInterrupted,
  effectiveVars,
  isStaticWidgetKind,
  refreshMs,
  ROW_AT_FIELD,
  sourceProblem,
  StruktError,
  type DashboardRow,
  type DashboardControl,
  type DashboardSource,
  type DashboardSpec,
  type Logger,
  type SourceProblem,
  type WidgetData,
  type WidgetResult,
} from '@strukt/shared';
import { z } from 'zod';
import type { MemoryLevel } from '../memory';
import type { DashboardModelReader } from './model';
import { vmPatternRunner } from './pattern';
import { MAX_SOURCE_ROWS, readResult, shapeRows, type RawResult } from './read';
import type { DashboardEntry, DashboardSpecSource } from './specs';
import { expandArgs, stableJson, TemplateError, type TemplateEnv } from './templates';
import { sourcesOf, transform } from './transforms';

// ---------- the ports ----------

/** A tool as the server lists it, with its annotations (hints from a server you confirmed). */
export interface McpToolInfo {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
  outputSchema?: Record<string, unknown>;
  annotations?: {
    readOnlyHint?: unknown;
    destructiveHint?: unknown;
    idempotentHint?: unknown;
    openWorldHint?: unknown;
    title?: unknown;
  };
}

/** A server a source names, as resolved for a dashboard's project. */
/** How the engine cuts one call short: its own timeout, and a signal (a sleep, Stop). */
export interface McpCallerOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
  /** The engine tries again on its next tick itself: the caller doesn't. */
  retry?: boolean;
}

export interface McpServerRef {
  /** The connection it resolves to: the same key means the same server and sign-in. */
  key: string;
  displayName: string;
  enabled: boolean;
}

/**
 * How the engine reaches MCP servers. The daemon backs it with its MCP host (app-wide servers
 * today; project servers with D18.2); tests use memory.
 */
export interface McpCaller {
  /** The server a project (null: the app) sees under this id, or null when there is none. */
  server(projectId: string | null, serverId: string): McpServerRef | null;
  listTools(projectId: string | null, serverId: string): Promise<McpToolInfo[]>;
  callTool(
    projectId: string | null,
    serverId: string,
    tool: string,
    args: Record<string, unknown>,
    options?: McpCallerOptions,
  ): Promise<RawResult & { isError?: boolean }>;
  /** Reads a resource (`resources/read`); without it, resource sources can't refresh. */
  readResource?(
    projectId: string | null,
    serverId: string,
    uri: string,
    options?: McpCallerOptions,
  ): Promise<RawResult>;
  /**
   * The name of a server a source names that isn't added on this Mac, when Strukt knows it
   * (the repo's `.strukt/mcp.json` entry waiting for you). Null when it doesn't.
   */
  missingName?(projectId: string | null, serverId: string): string | null;
}

export interface DashboardsNetwork {
  offline: boolean;
  lowBandwidth: boolean;
}

export interface DashboardsDeps {
  database: Database;
  specs: DashboardSpecSource;
  mcp: McpCaller;
  /** A project's environment by name, for `{{env.Name.url}}`. */
  env?: (projectId: string, name: string) => TemplateEnv | null;
  /** Records each refresh call in Activity (`purpose: 'dashboard'`). */
  calls?: CallRecorder;
  now?: () => number;
  network?: () => DashboardsNetwork;
  /** Whether you count as away (refresh slows ×6). */
  away?: (now: number) => boolean;
  memoryLevel?: () => MemoryLevel;
  log?: Logger;
  /** Reads results of sources with `read.from: "model"`; without it they are refused. */
  model?: DashboardModelReader;
  /** A call that takes longer than this fails. Default 30 s. */
  callTimeoutMs?: number;
  /**
   * Aborts calls in flight when the Mac sleeps or the connection drops (the engine's
   * interruptions). Such a call isn't a failure: the source stays due and runs on the next tick.
   */
  interrupted?: () => AbortSignal;
  /** At most this many refresh calls per server per minute. Default 30. */
  serverCallsPerMinute?: number;
}

// ---------- rules and numbers ----------

export const AWAY_SLOWDOWN = 6;
export const LOW_BANDWIDTH_MIN_MS = 15 * 60_000;
export const DEFAULT_CALL_TIMEOUT_MS = 30_000;
export const DEFAULT_SERVER_CALLS_PER_MINUTE = 30;
/** A rate-limited server waits 1, 2, 5, then 10 minutes. */
export const RATE_LIMIT_BACKOFF_MS = [1, 2, 5, 10].map((m) => m * 60_000);
/** A failing source waits its interval, then twice, four times… up to an hour (or its interval). */
export const MAX_ERROR_BACKOFF_MS = 60 * 60_000;
/** Data counts as stale a minute after its interval (the scheduler's own step). */
export const STALE_GRACE_MS = 60_000;

/** The tool's annotations allow refresh: read-only, and not destructive. */
export function refusalOf(tool: McpToolInfo | undefined, name: string, serverName: string): string | null {
  if (!tool) return `${serverName} has no tool called ${name}.`;
  const a = tool.annotations ?? {};
  if (a.destructiveHint === true) return `${name} can change or delete things, so refresh never calls it.`;
  if (a.readOnlyHint !== true) return `${name} isn't marked read-only, so refresh never calls it.`;
  return null;
}

/**
 * A tool the server doesn't mark read-only, and doesn't mark destructive either: refresh calls
 * it only after you allowed the exact call.
 */
export const isUnmarkedTool = (tool: McpToolInfo | null | undefined): tool is McpToolInfo =>
  !!tool && tool.annotations?.destructiveHint !== true && tool.annotations?.readOnlyHint !== true;

/** An allowance for an unmarked tool is kept as this prefix and the call's approval hash. */
export const UNMARKED_ALLOWANCE = 'unmarked:';

/** How long a failing source waits before its next try. */
export function errorBackoffMs(failures: number, intervalMs: number): number {
  const n = Math.max(1, failures);
  return Math.min(intervalMs * 2 ** (n - 1), Math.max(intervalMs, MAX_ERROR_BACKOFF_MS));
}

const RATE_LIMITED = /\b429\b|rate.?limit|too many requests|slow down/i;
/** `Retry-After: 120` or "retry after 120 seconds", in ms. */
function retryAfterMs(message: string): number | null {
  const m = /retry[- ]after\D{0,4}(\d{1,6})/i.exec(message);
  return m ? Number(m[1]) * 1000 : null;
}

const sha = (value: unknown) => createHash('sha256').update(stableJson(value)).digest('hex').slice(0, 32);

const NEEDS_APPROVAL = 'Confirm this dashboard’s calls before it refreshes.';
const CHANGED = 'This source or its tool changed since you confirmed it. Check it again.';
const unmarkedText = (tool: string) =>
  `${tool} isn't marked read-only, so refresh calls it only if you allow this exact call.`;
const UNMARKED_CHANGED =
  'This call or its tool changed since you allowed it. A tool that isn’t marked read-only needs your allow again.';

// ---------- inputs ----------

const ScopeId = z.string().min(1).max(64).nullable().default(null);
export const ListDashboardsInput = z.strictObject({
  /** A project's dashboards; null (or left out) for the app's (Home). */
  projectId: ScopeId,
});
export const DashboardInput = z.strictObject({
  projectId: ScopeId,
  dashboardId: z.string().regex(/^[a-z0-9][a-z0-9-]{0,47}$/),
});
export const UnmarkedCallInput = DashboardInput.extend({
  sourceId: z.string().regex(/^[a-z0-9][a-z0-9-]{0,47}$/),
});
export const SetViewInput = DashboardInput.extend({
  /** Your choice per var of the range and filter bar; null puts a var back to the dashboard's default. */
  vars: z.record(z.string().regex(/^[A-Za-z_][\w-]{0,47}$/), z.string().max(100).nullable()),
});
export const AllowUnmarkedInput = UnmarkedCallInput.extend({
  /** The call's hash as the card showed it: a call that changed since is refused. */
  hash: z.string().regex(/^[a-f0-9]{32}$/),
});

// ---------- outputs ----------

export type SourceState =
  /** Its rows are fresh. */
  | 'ok'
  /** It hasn't refreshed yet. */
  | 'pending'
  /** The last refresh failed; the rows are the last good ones. */
  | 'error'
  /** You haven't confirmed its call. */
  | 'needs_approval'
  /** It changed since you confirmed it. */
  | 'changed'
  /** Its tool isn't marked read-only: it refreshes only once you allow the exact call. */
  | 'unmarked'
  /** Refresh never calls it (not read-only, no such tool, a model reading). */
  | 'refused'
  /** The server it reads isn't added on this Mac: "Needs the Resend MCP server". */
  | 'needs_server';

export interface DashboardSourceStatus {
  id: string;
  server: string;
  tool: string | null;
  resource: string | null;
  state: SourceState;
  error: string | null;
  /** When its rows were fetched. */
  updatedAt: number | null;
  /** The next scheduled try. */
  nextAt: number | null;
  intervalMs: number;
  rows: number;
  truncated: boolean;
  /** Why it has no current rows, in plain words, with one fix. */
  problem: SourceProblem | null;
}

export interface DashboardSummary {
  projectId: string | null;
  id: string;
  title: string;
  description: string | null;
  /** Why the spec can't be used (it then shows nothing). */
  problem: string | null;
  widgetCount: number;
  sourceCount: number;
  /** The oldest data it shows. */
  updatedAt: number | null;
  /** Sources waiting for you to confirm their calls. */
  needsApproval: number;
  /** Sources whose last refresh failed or that refresh won't call. */
  problems: number;
  /** Servers its sources read that aren't added on this Mac, by id, with their names. */
  needsServers: { id: string; displayName: string }[];
  /** Every server its sources read, by id (a project's page lists them). */
  servers: string[];
}

/** The range and filter bar: each control with the value it has for you and the spec's default. */
export interface DashboardControlView {
  control: DashboardControl;
  value: string;
  default: string;
}

export interface DashboardView extends DashboardSummary {
  spec: DashboardSpec | null;
  /** The header's range and filter bar, with your choices on this Mac. */
  controls: DashboardControlView[];
  /** One result per widget that has data, by widget id. */
  results: Record<string, WidgetResult>;
  sources: DashboardSourceStatus[];
  offline: boolean;
}

export interface ApproveResult {
  approved: string[];
  refused: { source: string; reason: string }[];
  /** Sources whose tool isn't marked read-only and that you haven't allowed: their own card asks. */
  waiting?: string[];
}

/** The exact call of a source whose tool isn't marked read-only, for the allow card. */
export interface UnmarkedCall {
  sourceId: string;
  serverId: string;
  /** The server's name, as it shows it. */
  server: string;
  /** The project whose server it is, for an app dashboard's source. */
  project: string | null;
  tool: string;
  description: string | null;
  args: Record<string, unknown>;
  /** The tool's marks as the server gives them. */
  annotations: Record<string, unknown>;
  /** What you allow: the server, tool, arguments and the tool's definition. */
  hash: string;
  /** You allowed this exact call already. */
  allowed: boolean;
}

export interface SourceTest {
  rows: DashboardRow[];
  truncated: boolean;
  error: string | null;
  /** Refresh would never make this call (not read-only, no such tool, a model reading). */
  refused?: boolean;
  /** Refused because its tool isn't marked read-only and you haven't allowed this call yet. */
  unmarked?: boolean;
  /** What the call gave back, when asked for (the builder's survey reads it its own way). */
  raw?: RawResult;
}

/** A raw result handed back by `test` keeps at most this much text. */
const MAX_RAW_TEXT = 200_000;

// ---------- the engine ----------

interface Planned {
  entry: DashboardEntry & { spec: DashboardSpec };
  sourceId: string;
  source: DashboardSource;
  scope: string;
  /** The project the source's server is resolved for. */
  serverProject: string | null;
  intervalMs: number;
  /** The vars it runs with: the spec's defaults and your choices in the bar. */
  vars: Record<string, string | number | boolean>;
}

type Prepared =
  | { ok: true; server: McpServerRef; tool: McpToolInfo | null; approvalHash: string; callKey: string }
  | {
      ok: false;
      state: Exclude<SourceState, 'ok' | 'pending' | 'error' | 'needs_server'> | 'error';
      error: string;
      callKey: string;
    };

const scopeOf = (projectId: string | null) => projectId ?? '';
/** A name for a server known only by its id: `better-stack` → "Better Stack". */
const nameFromId = (id: string) =>
  id
    .split('-')
    .filter(Boolean)
    .map((w) => w[0]!.toUpperCase() + w.slice(1))
    .join(' ') || id;

export function createDashboards(deps: DashboardsDeps) {
  const { db } = deps.database;
  const now = deps.now ?? Date.now;
  const network = deps.network ?? (() => ({ offline: false, lowBandwidth: false }));
  const callTimeoutMs = deps.callTimeoutMs ?? DEFAULT_CALL_TIMEOUT_MS;
  const perMinute = deps.serverCallsPerMinute ?? DEFAULT_SERVER_CALLS_PER_MINUTE;
  /** Calls per server in the last minute, and servers backing off after a rate limit. */
  const recent = new Map<string, number[]>();
  const slowDown = new Map<string, { until: number; strikes: number }>();
  let running: Promise<void> | null = null;

  // ----- planning -----

  function intervalOf(spec: DashboardSpec, source: DashboardSource, at: number): number {
    let ms = refreshMs(source.refresh ?? spec.refresh);
    if (!Number.isFinite(ms)) ms = 5 * 60_000;
    if (network().lowBandwidth) ms = Math.max(ms, LOW_BANDWIDTH_MIN_MS);
    if (deps.away?.(at)) ms *= AWAY_SLOWDOWN;
    return ms;
  }

  /** Your choices in a dashboard's range and filter bar, as saved on this Mac. */
  function chosenOf(projectId: string | null, dashboardId: string): Record<string, unknown> {
    return (
      db
        .select({ vars: dashboardViews.vars })
        .from(dashboardViews)
        .where(and(eq(dashboardViews.scope, scopeOf(projectId)), eq(dashboardViews.dashboardId, dashboardId)))
        .get()?.vars ?? {}
    );
  }

  function plan(entry: DashboardEntry & { spec: DashboardSpec }, at: number): Planned[] {
    const vars = effectiveVars(entry.spec, chosenOf(entry.projectId, entry.id));
    return Object.entries(entry.spec.sources).map(([sourceId, source]) => ({
      vars,
      entry,
      sourceId,
      source,
      scope: scopeOf(entry.projectId),
      serverProject: entry.projectId ?? source.project ?? null,
      intervalMs: intervalOf(entry.spec, source, at),
    }));
  }

  function templateContext(p: Planned, at: number, keepTime: boolean) {
    const project = p.serverProject;
    return {
      now: at,
      vars: p.vars,
      keepTime,
      ...(project && deps.env ? { env: (name: string) => deps.env!(project, name) } : {}),
    };
  }

  /** Resolves the source's server and tool and checks every rule; makes no call. */
  async function prepare(p: Planned, at: number): Promise<Prepared> {
    const { source } = p;
    const what = source.tool ?? source.resource ?? '';
    let callKey = sha({ server: source.server, project: p.serverProject, what, args: source.args });
    const server = deps.mcp.server(p.serverProject, source.server);
    if (!server)
      return {
        ok: false,
        state: 'refused',
        error: `There is no MCP server called ${source.server}.`,
        callKey,
      };
    let keyArgs: Record<string, Json>;
    try {
      keyArgs = expandArgs(source.args, templateContext(p, at, true));
    } catch (error) {
      return { ok: false, state: 'refused', error: messageOf(error), callKey };
    }
    callKey = sha({
      server: server.key,
      tool: source.tool ?? null,
      resource: source.resource ?? null,
      args: keyArgs,
    });
    if (!server.enabled)
      return { ok: false, state: 'error', error: `${server.displayName} is turned off.`, callKey };
    if (source.read.from === 'model' && !deps.model)
      return {
        ok: false,
        state: 'refused',
        error:
          'This source reads its result with AI, which needs Claude connected in Settings › Connections.',
        callKey,
      };
    let tool: McpToolInfo | null = null;
    if (source.tool) {
      let tools: McpToolInfo[];
      try {
        tools = await deps.mcp.listTools(p.serverProject, source.server);
      } catch (error) {
        return { ok: false, state: 'error', error: messageOf(error), callKey };
      }
      tool = tools.find((t) => t.name === source.tool) ?? null;
      const refusal = refusalOf(tool ?? undefined, source.tool, server.displayName);
      if (refusal && !isUnmarkedTool(tool)) return { ok: false, state: 'refused', error: refusal, callKey };
    } else if (!deps.mcp.readResource) {
      return {
        ok: false,
        state: 'refused',
        error: `Reading ${server.displayName}’s resources isn’t available here.`,
        callKey,
      };
    }
    const approvalHash = approvalHashOf(p, server, tool);
    const approval = db
      .select()
      .from(dashboardApprovals)
      .where(
        and(
          eq(dashboardApprovals.scope, p.scope),
          eq(dashboardApprovals.dashboardId, p.entry.id),
          eq(dashboardApprovals.sourceId, p.sourceId),
        ),
      )
      .get();
    if (source.tool && isUnmarkedTool(tool)) {
      if (approval?.hash === UNMARKED_ALLOWANCE + approvalHash)
        return { ok: true, server, tool, approvalHash, callKey };
      const before = approval?.hash.startsWith(UNMARKED_ALLOWANCE) === true;
      return {
        ok: false,
        state: 'unmarked',
        error: before ? UNMARKED_CHANGED : unmarkedText(source.tool),
        callKey,
      };
    }
    if (!approval) return { ok: false, state: 'needs_approval', error: NEEDS_APPROVAL, callKey };
    if (approval.hash !== approvalHash) return { ok: false, state: 'changed', error: CHANGED, callKey };
    return { ok: true, server, tool, approvalHash, callKey };
  }

  function approvalHashOf(p: Planned, server: McpServerRef, tool: McpToolInfo | null): string {
    return sha({
      server: server.key,
      project: p.serverProject,
      tool: p.source.tool ?? null,
      resource: p.source.resource ?? null,
      args: p.source.args,
      // The values the templates fill in from the dashboard's own defaults and the project's env:
      // a commit that changes only those changes the call, so it asks again. Your own choices in
      // the filter bar and time ranges stay out (time templates are kept as written).
      values: expandArgs(p.source.args, {
        ...templateContext(p, 0, true),
        vars: effectiveVars(p.entry.spec, {}),
      }),
      // Reading with AI spends tokens: you confirm the fields it reads, and how often, too.
      ...(p.source.read.from === 'model'
        ? { model: p.source.read.fields, refresh: p.source.refresh ?? p.entry.spec.refresh ?? null }
        : {}),
      definition: tool
        ? {
            input: tool.inputSchema ?? null,
            output: tool.outputSchema ?? null,
            annotations: tool.annotations ?? null,
          }
        : null,
    });
  }

  // ----- the cache -----

  const rowOf = (scope: string, dashboardId: string, sourceId: string): DashboardSourceRow | undefined =>
    db
      .select()
      .from(dashboardSources)
      .where(
        and(
          eq(dashboardSources.scope, scope),
          eq(dashboardSources.dashboardId, dashboardId),
          eq(dashboardSources.sourceId, sourceId),
        ),
      )
      .get();

  function save(p: Planned, values: Partial<DashboardSourceRow> & { callKey: string }) {
    db.insert(dashboardSources)
      .values({ scope: p.scope, dashboardId: p.entry.id, sourceId: p.sourceId, ...values })
      .onConflictDoUpdate({
        target: [dashboardSources.scope, dashboardSources.dashboardId, dashboardSources.sourceId],
        set: values,
      })
      .run();
  }

  function saveRows(
    p: Planned,
    callKey: string,
    rows: DashboardRow[],
    truncated: boolean,
    at: number,
    rawHash: string | null = null,
  ) {
    db.transaction((tx) => {
      tx.insert(dashboardSources)
        .values({
          scope: p.scope,
          dashboardId: p.entry.id,
          sourceId: p.sourceId,
          callKey,
          state: 'ok',
          rows: rows as Json[],
          truncated,
          fetchedAt: at,
          attemptedAt: at,
          error: null,
          failures: 0,
          retryAt: null,
          rawHash,
        })
        .onConflictDoUpdate({
          target: [dashboardSources.scope, dashboardSources.dashboardId, dashboardSources.sourceId],
          set: {
            callKey,
            state: 'ok',
            rows: rows as Json[],
            truncated,
            fetchedAt: at,
            attemptedAt: at,
            error: null,
            failures: 0,
            retryAt: null,
            rawHash,
          },
        })
        .run();
      if (p.source.keep) {
        const keepMs = Number(p.source.keep.slice(0, -1)) * 86_400_000;
        const stamp = new Date(at).toISOString();
        tx.insert(dashboardHistory)
          .values({
            scope: p.scope,
            dashboardId: p.entry.id,
            sourceId: p.sourceId,
            at,
            rows: rows.map((r) => ({ ...r, [ROW_AT_FIELD]: stamp })) as Json[],
          })
          .onConflictDoNothing()
          .run();
        tx.delete(dashboardHistory)
          .where(
            and(
              eq(dashboardHistory.scope, p.scope),
              eq(dashboardHistory.dashboardId, p.entry.id),
              eq(dashboardHistory.sourceId, p.sourceId),
              lte(dashboardHistory.at, at - keepMs),
            ),
          )
          .run();
      }
    });
  }

  function saveError(
    p: Planned,
    callKey: string,
    error: string,
    at: number,
    state: Exclude<SourceState, 'ok' | 'pending' | 'needs_server'>,
  ) {
    const prev = rowOf(p.scope, p.entry.id, p.sourceId);
    const counts = state === 'error';
    const failures = counts ? (prev?.failures ?? 0) + 1 : (prev?.failures ?? 0);
    save(p, {
      callKey,
      state,
      error,
      attemptedAt: at,
      failures,
      // Requirements (not confirmed, not read-only) are looked at again each interval, without backoff.
      retryAt: at + (counts ? errorBackoffMs(failures, p.intervalMs) : p.intervalMs),
    });
  }

  /** The rows a source serves: its last good rows, or for `keep` sources every kept refresh. */
  function rowsOf(
    p: Planned,
    row: DashboardSourceRow | undefined,
  ): { rows: DashboardRow[]; truncated: boolean } {
    if (!row) return { rows: [], truncated: false };
    if (!p.source.keep) return { rows: row.rows as DashboardRow[], truncated: row.truncated };
    const kept = db
      .select()
      .from(dashboardHistory)
      .where(
        and(
          eq(dashboardHistory.scope, p.scope),
          eq(dashboardHistory.dashboardId, p.entry.id),
          eq(dashboardHistory.sourceId, p.sourceId),
        ),
      )
      .orderBy(dashboardHistory.at)
      .all()
      .flatMap((h) => h.rows as DashboardRow[]);
    return { rows: kept.slice(-MAX_SOURCE_ROWS), truncated: row.truncated || kept.length > MAX_SOURCE_ROWS };
  }

  // ----- calls -----

  function allowed(serverKey: string, at: number): boolean {
    const slow = slowDown.get(serverKey);
    if (slow && at < slow.until) return false;
    const times = (recent.get(serverKey) ?? []).filter((t) => t > at - 60_000);
    recent.set(serverKey, times);
    return times.length < perMinute;
  }

  async function call(p: Planned, prepared: Extract<Prepared, { ok: true }>, at: number): Promise<RawResult> {
    const { source } = p;
    const args = expandArgs(source.args, templateContext(p, at, false));
    recent.set(prepared.server.key, [...(recent.get(prepared.server.key) ?? []), at]);
    const handle = deps.calls?.start({
      kind: 'mcp',
      service: `mcp:${source.server}`,
      name: source.tool ?? 'read resource',
      purpose: 'dashboard',
      projectId: p.serverProject,
      at,
    });
    try {
      const result = (await deadline(
        (signal) => {
          const options = { signal, timeoutMs: callTimeoutMs, retry: false };
          return source.tool
            ? deps.mcp.callTool(p.serverProject, source.server, source.tool, args, options)
            : deps.mcp.readResource!(p.serverProject, source.server, source.resource!, options);
        },
        {
          timeoutMs: callTimeoutMs,
          // Your Stop in the builder's chat, and the Mac sleeping or going offline.
          signals: [callSignal(), deps.interrupted?.()],
          timeoutMessage: `${prepared.server.displayName} didn’t answer in ${Math.round(callTimeoutMs / 1000)} s.`,
        },
      )) as RawResult & { isError?: boolean };
      if (result.isError)
        throw new StruktError(
          'UNAVAILABLE',
          `${source.tool} said: ${result.text.slice(0, 300) || 'it failed'}`,
        );
      handle?.end({ outcome: 'ok' });
      const slow = slowDown.get(prepared.server.key);
      if (slow) slowDown.delete(prepared.server.key);
      return result;
    } catch (error) {
      // A sleep, a dropped connection or your Stop isn't the server failing.
      if (isInterrupted(error) || isCallStopped(error)) {
        handle?.end({ outcome: 'interrupted', error: messageOf(error).slice(0, 300) });
        throw error;
      }
      handle?.end({ outcome: 'error', error: messageOf(error).slice(0, 300) });
      const message = messageOf(error);
      if (RATE_LIMITED.test(message)) {
        const strikes = (slowDown.get(prepared.server.key)?.strikes ?? 0) + 1;
        const wait =
          retryAfterMs(message) ??
          RATE_LIMIT_BACKOFF_MS[Math.min(strikes, RATE_LIMIT_BACKOFF_MS.length) - 1]!;
        slowDown.set(prepared.server.key, { until: at + wait, strikes });
      }
      throw error;
    }
  }

  /**
   * Reads a result into the source's rows. A source read with AI reuses its last rows when the
   * raw result is the same as theirs (`cached`), so the model runs only on a change.
   */
  async function readSource(
    p: Planned,
    result: RawResult,
    cached: boolean,
  ): Promise<
    | { ok: true; rows: DashboardRow[]; truncated: boolean; rawHash: string | null }
    | { ok: false; error: string }
  > {
    const what = p.source.tool ?? 'The resource';
    const rule = p.source.read;
    if (rule.from !== 'model') {
      const read = readResult(rule, result, what, vmPatternRunner);
      if (!read.ok) return read;
      return { ok: true, rows: shapeRows(p.source, read.rows), truncated: read.truncated, rawHash: null };
    }
    const rawHash = sha({ text: result.text, structured: result.structured ?? null, fields: rule.fields });
    const prev = cached ? rowOf(p.scope, p.entry.id, p.sourceId) : undefined;
    if (prev?.rawHash === rawHash && prev.fetchedAt != null)
      return { ok: true, rows: prev.rows as DashboardRow[], truncated: prev.truncated, rawHash };
    if (!deps.model) return { ok: false, error: 'Reading with AI isn’t available here.' };
    try {
      const out = await deps.model.read({
        fields: rule.fields,
        result,
        what: p.source.tool ?? p.source.resource ?? what,
        projectId: p.serverProject,
      });
      return { ok: true, rows: shapeRows(p.source, out.rows), truncated: out.truncated, rawHash };
    } catch (error) {
      return { ok: false, error: `Reading the result with AI failed: ${messageOf(error).slice(0, 200)}` };
    }
  }

  /**
   * Refreshes the given sources: prepares each, groups them by call, makes each call once and
   * reads its result for every source that shares it.
   */
  async function refreshSources(planned: Planned[], at: number): Promise<number> {
    const groups = new Map<string, { p: Planned; prepared: Extract<Prepared, { ok: true }> }[]>();
    for (const p of planned) {
      const prepared = await prepare(p, at);
      if (!prepared.ok) {
        saveError(p, prepared.callKey, prepared.error, at, prepared.state);
        continue;
      }
      groups.set(prepared.callKey, [...(groups.get(prepared.callKey) ?? []), { p, prepared }]);
    }
    let calls = 0;
    // Servers run side by side; one server's calls run one after another.
    const byServer = new Map<string, (typeof groups extends Map<string, infer V> ? V : never)[]>();
    for (const group of groups.values()) {
      const key = group[0]!.prepared.server.key;
      byServer.set(key, [...(byServer.get(key) ?? []), group]);
    }
    await Promise.all(
      [...byServer.entries()].map(async ([serverKey, list]) => {
        for (const group of list) {
          const first = group[0]!;
          // Over the server's rate cap, or it asked to slow down: it stays due for a later tick.
          if (!allowed(serverKey, at)) continue;
          calls++;
          let result: RawResult;
          try {
            result = await call(first.p, first.prepared, at);
          } catch (error) {
            // Cut by a sleep or a dropped connection: no failure counts, and the sources stay
            // due, so the next tick (or the catch-up refresh once online) runs them again.
            if (isInterrupted(error) || isCallStopped(error)) continue;
            for (const { p, prepared } of group)
              saveError(p, prepared.callKey, messageOf(error), at, 'error');
            continue;
          }
          for (const { p, prepared } of group) {
            const read = await readSource(p, result, true);
            if (!read.ok) saveError(p, prepared.callKey, read.error, at, 'error');
            else saveRows(p, prepared.callKey, read.rows, read.truncated, at, read.rawHash);
          }
        }
      }),
    );
    return calls;
  }

  const usable = (entries: DashboardEntry[]) =>
    entries.filter((e): e is DashboardEntry & { spec: DashboardSpec } => e.spec !== null);

  function isDue(p: Planned, at: number): boolean {
    const row = rowOf(p.scope, p.entry.id, p.sourceId);
    if (!row || row.attemptedAt === null) return true;
    if (row.retryAt !== null) return at >= row.retryAt;
    return at >= row.attemptedAt + p.intervalMs;
  }

  function memoryTooLow(): boolean {
    const level = deps.memoryLevel?.() ?? 'ok';
    return level === 'critical' || level === 'emergency';
  }

  /**
   * Removes cached rows of dashboards and sources that are gone, in the scopes the spec source
   * listed (a project whose folder can't be read keeps its rows).
   */
  function prune(entries: DashboardEntry[]) {
    const live = new Set<string>();
    const scopes = new Set(entries.map((e) => scopeOf(e.projectId)));
    for (const e of entries)
      for (const id of Object.keys(e.spec?.sources ?? {})) live.add(`${scopeOf(e.projectId)}/${e.id}/${id}`);
    for (const table of [dashboardSources, dashboardHistory] as const)
      for (const r of db
        .selectDistinct({ scope: table.scope, d: table.dashboardId, s: table.sourceId })
        .from(table)
        .all())
        if (scopes.has(r.scope) && !live.has(`${r.scope}/${r.d}/${r.s}`))
          db.delete(table)
            .where(and(eq(table.scope, r.scope), eq(table.dashboardId, r.d), eq(table.sourceId, r.s)))
            .run();
  }

  // ----- views -----

  function statusOf(
    p: Planned,
    row: DashboardSourceRow | undefined,
    at: number,
    /** For a list: the rows a source serves aren't read (a kept source's history can be large). */
    light = false,
  ): DashboardSourceStatus {
    const served = light ? { rows: [], truncated: false } : rowsOf(p, row);
    const error = row?.error ?? null;
    let state: SourceState = row?.state ?? 'pending';
    if (state === 'ok' && row?.fetchedAt == null) state = 'pending';
    // Before its first refresh, a source you haven't confirmed says so at once.
    if (state === 'pending' && !hasApproval(p)) state = 'needs_approval';
    // A server that isn't added says so before anything else: no confirm or refresh helps.
    const missing = missingServer(p);
    if (missing) state = 'needs_server';
    const nextAt = row?.retryAt ?? (row?.attemptedAt != null ? row.attemptedAt + p.intervalMs : at);
    return {
      id: p.sourceId,
      server: p.source.server,
      tool: p.source.tool ?? null,
      resource: p.source.resource ?? null,
      state,
      error: missing
        ? `Connect ${missing.displayName} to view this dashboard.`
        : state === 'needs_approval'
          ? NEEDS_APPROVAL
          : error,
      updatedAt: row?.fetchedAt ?? null,
      nextAt,
      intervalMs: p.intervalMs,
      rows: served.rows.length,
      truncated: served.truncated,
      problem: sourceProblem(
        state,
        missing ? null : state === 'needs_approval' ? NEEDS_APPROVAL : error,
        missing?.displayName ??
          deps.mcp.server(p.serverProject, p.source.server)?.displayName ??
          nameFromId(p.source.server),
        { offline: network().offline && state !== 'ok' && state !== 'pending' },
      ),
    };
  }

  /** The server a source names, when it isn't added on this Mac. */
  function missingServer(p: Planned): { id: string; displayName: string } | null {
    if (deps.mcp.server(p.serverProject, p.source.server)) return null;
    const id = p.source.server;
    const named = deps.mcp.missingName?.(p.serverProject, id) ?? null;
    return { id, displayName: named ?? nameFromId(id) };
  }

  const hasApproval = (p: Planned) =>
    db
      .select({ hash: dashboardApprovals.hash })
      .from(dashboardApprovals)
      .where(
        and(
          eq(dashboardApprovals.scope, p.scope),
          eq(dashboardApprovals.dashboardId, p.entry.id),
          eq(dashboardApprovals.sourceId, p.sourceId),
        ),
      )
      .get() !== undefined;

  function widgetResult(
    data: WidgetData,
    planned: Map<string, Planned>,
    rows: Map<string, DashboardSourceRow | undefined>,
    at: number,
  ): WidgetResult {
    const used = sourcesOf(data).filter((id) => planned.has(id));
    const sourceRows: Record<string, readonly DashboardRow[]> = {};
    let updatedAt: number | undefined;
    let stale = false;
    let truncated = false;
    let error: string | undefined;
    let problem: SourceProblem | undefined;
    let fetched = false;
    for (const id of used) {
      const p = planned.get(id)!;
      const row = rows.get(id);
      const served = rowsOf(p, row);
      sourceRows[id] = served.rows;
      truncated ||= served.truncated;
      if (row?.fetchedAt != null) {
        fetched = true;
        updatedAt = updatedAt === undefined ? row.fetchedAt : Math.min(updatedAt, row.fetchedAt);
        if (network().offline || at - row.fetchedAt > p.intervalMs + STALE_GRACE_MS) stale = true;
      }
      const status = statusOf(p, row, at);
      if (status.problem && !problem) {
        problem = status.problem;
        error = status.problem.reason;
      }
      if (status.problem && row?.fetchedAt != null) stale = true;
    }
    let out: { rows: DashboardRow[]; truncated: boolean };
    const vars = planned.values().next().value?.vars ?? {};
    try {
      // A widget whose sources never gave rows has nothing to show: a count over nothing would
      // read as a real 0 while the source isn't connected or hasn't refreshed yet.
      out = fetched ? transform(bindDataVars(data, vars), sourceRows) : { rows: [], truncated: false };
    } catch {
      out = { rows: [], truncated: false };
      if (!error) {
        error = 'This widget’s data could not be worked out.';
        problem = { kind: 'invalid_response', reason: error, fix: 'change', fixLabel: 'Change with AI' };
      }
    }
    return {
      rows: out.rows,
      ...(updatedAt !== undefined ? { updatedAt } : {}),
      ...(stale ? { stale: true } : {}),
      ...(error ? { error } : {}),
      ...(problem ? { problem } : {}),
      ...(truncated || out.truncated ? { truncated: true } : {}),
    };
  }

  /**
   * A dashboard as a list shows it: its states and the age of its data, without reading the rows
   * of each source or working out its widgets (F-005: a project's page lists every dashboard
   * every 10 s, and kept sources' history grows all day).
   */
  function summaryOf(entry: DashboardEntry, at: number): DashboardSummary {
    const {
      spec: _spec,
      controls: _controls,
      results: _results,
      sources: _sources,
      offline: _offline,
      ...summary
    } = viewOf(entry, at, true);
    return summary;
  }

  function viewOf(entry: DashboardEntry, at: number, light = false): DashboardView {
    const base = {
      projectId: entry.projectId,
      id: entry.id,
      title: entry.spec?.title ?? entry.id,
      description: entry.spec?.description ?? null,
      problem: entry.problem ?? null,
      widgetCount: entry.spec?.widgets.length ?? 0,
      sourceCount: entry.spec ? Object.keys(entry.spec.sources).length : 0,
      offline: network().offline,
    };
    if (!entry.spec)
      return {
        ...base,
        updatedAt: null,
        needsApproval: 0,
        problems: 0,
        needsServers: [],
        servers: [],
        spec: null,
        controls: [],
        results: {},
        sources: [],
      };
    const planned = new Map(
      plan(entry as DashboardEntry & { spec: DashboardSpec }, at).map((p) => [p.sourceId, p]),
    );
    const rows = new Map(
      [...planned.values()].map((p) => [p.sourceId, rowOf(p.scope, p.entry.id, p.sourceId)]),
    );
    const sources = [...planned.values()].map((p) => statusOf(p, rows.get(p.sourceId), at, light));
    const results: Record<string, WidgetResult> = {};
    for (const w of light ? [] : entry.spec.widgets) {
      if (isStaticWidgetKind(w.type)) continue;
      results[w.id] = widgetResult((w as { data: WidgetData }).data, planned, rows, at);
    }
    const ages = sources.map((s) => s.updatedAt).filter((t): t is number => t !== null);
    return {
      ...base,
      updatedAt: ages.length ? Math.min(...ages) : null,
      needsApproval: sources.filter(
        (s) => s.state === 'needs_approval' || s.state === 'changed' || s.state === 'unmarked',
      ).length,
      problems: sources.filter((s) => s.state === 'error' || s.state === 'refused').length,
      needsServers: [
        ...new Map(
          [...planned.values()]
            .map((p) => missingServer(p))
            .filter((m): m is { id: string; displayName: string } => m !== null)
            .map((m) => [m.id, m] as const),
        ).values(),
      ],
      servers: [...new Set(Object.values(entry.spec.sources).map((x) => x.server))],
      spec: entry.spec,
      controls: controlsOf(entry.spec, entry.projectId, entry.id),
      results,
      sources,
    };
  }

  function controlsOf(spec: DashboardSpec, projectId: string | null, id: string): DashboardControlView[] {
    const vars = effectiveVars(spec, chosenOf(projectId, id));
    return (spec.controls ?? []).map((control) => ({
      control,
      value: String(vars[control.var] ?? ''),
      default: String(spec.vars[control.var] ?? ''),
    }));
  }

  /** A source whose tool is unmarked, with its server and tool; anything else is refused. */
  async function unmarkedOf(projectId: string | null, dashboardId: string, sourceId: string) {
    const entry = await find(projectId, dashboardId);
    if (!entry.spec) throw new StruktError('INVALID_INPUT', entry.problem ?? 'This dashboard can’t be read.');
    const p = plan(entry as DashboardEntry & { spec: DashboardSpec }, now()).find(
      (x) => x.sourceId === sourceId,
    );
    if (!p) throw new StruktError('NOT_FOUND', `${dashboardId} has no source called ${sourceId}.`);
    const { source } = p;
    if (!source.tool)
      throw new StruktError('INVALID_INPUT', `${sourceId} reads a resource. Confirm the dashboard’s calls.`);
    const server = deps.mcp.server(p.serverProject, source.server);
    if (!server) throw new StruktError('NOT_FOUND', `There is no MCP server called ${source.server}.`);
    const tool =
      (await deps.mcp.listTools(p.serverProject, source.server)).find((t) => t.name === source.tool) ?? null;
    if (!isUnmarkedTool(tool)) {
      const refusal = refusalOf(tool ?? undefined, source.tool, server.displayName);
      throw new StruktError(
        'INVALID_INPUT',
        refusal ?? `${source.tool} is marked read-only. Confirm the dashboard’s calls instead.`,
      );
    }
    return { p, server, tool };
  }

  async function find(projectId: string | null, dashboardId: string): Promise<DashboardEntry> {
    const entry = (await deps.specs.list(projectId)).find(
      (e) => e.id === dashboardId && e.projectId === projectId,
    );
    if (!entry) throw new StruktError('NOT_FOUND', `There is no dashboard called ${dashboardId}.`);
    return entry;
  }

  async function tick(at: number): Promise<void> {
    if (network().offline || memoryTooLow()) return;
    const entries = await deps.specs.list();
    prune(entries);
    const due = usable(entries)
      .flatMap((e) => plan(e, at))
      .filter((p) => isDue(p, at));
    if (!due.length) return;
    const calls = await refreshSources(due, at);
    if (calls) deps.log?.debug({ sources: due.length, calls }, 'dashboards refreshed');
  }

  const service = {
    /** A project's dashboards (or the app's), with their data age and what needs you. */
    async list(input: z.input<typeof ListDashboardsInput> = {}): Promise<DashboardSummary[]> {
      const { projectId } = ListDashboardsInput.parse(input);
      const at = now();
      return (await deps.specs.list(projectId))
        .filter((e) => e.projectId === projectId)
        .map((e) => summaryOf(e, at));
    },

    /** A server's tools with their annotations, as the dashboard's project reaches it. Calls none. */
    async tools(input: { projectId: string | null; serverId: string }): Promise<McpToolInfo[]> {
      if (!deps.mcp.server(input.projectId, input.serverId))
        throw new StruktError('NOT_FOUND', `There is no MCP server called ${input.serverId} here.`);
      return deps.mcp.listTools(input.projectId, input.serverId);
    },

    /**
     * Rows the builder sampled just before you confirmed a new dashboard: each confirmed source
     * that has no rows yet shows them at once, dated when they were sampled. A refresh replaces
     * them. A source that isn't confirmed, or already has rows, is left as it is.
     */
    async seed(input: {
      projectId: string | null;
      dashboardId: string;
      rows: Record<string, DashboardRow[]>;
      sampledAt: number;
    }): Promise<{ seeded: string[] }> {
      const entry = await find(input.projectId, input.dashboardId);
      if (!entry.spec) return { seeded: [] };
      const seeded: string[] = [];
      const at = Math.min(input.sampledAt, now());
      for (const p of plan(entry as DashboardEntry & { spec: DashboardSpec }, now())) {
        const rows = input.rows[p.sourceId];
        if (!rows || rowOf(p.scope, p.entry.id, p.sourceId)?.fetchedAt != null) continue;
        const prepared = await prepare(p, now());
        if (!prepared.ok) continue;
        const shaped = rows.slice(0, MAX_SOURCE_ROWS);
        saveRows(p, prepared.callKey, shaped, rows.length > MAX_SOURCE_ROWS, at);
        // Due at the next tick, so the sampled rows are replaced by fresh ones soon.
        db.update(dashboardSources)
          .set({ retryAt: now() })
          .where(
            and(
              eq(dashboardSources.scope, p.scope),
              eq(dashboardSources.dashboardId, p.entry.id),
              eq(dashboardSources.sourceId, p.sourceId),
            ),
          )
          .run();
        seeded.push(p.sourceId);
      }
      return { seeded };
    },

    /** A dashboard's spec and its latest results: one per widget, from the cache. Calls nothing. */
    async get(input: z.input<typeof DashboardInput>): Promise<DashboardView> {
      const { projectId, dashboardId } = DashboardInput.parse(input);
      return viewOf(await find(projectId, dashboardId), now());
    },

    /** Refresh: every confirmed read-only source of the dashboard, now, whatever its interval. */
    async refresh(input: z.input<typeof DashboardInput>): Promise<DashboardView> {
      const { projectId, dashboardId } = DashboardInput.parse(input);
      const entry = await find(projectId, dashboardId);
      if (network().offline)
        throw new StruktError(
          'UNAVAILABLE',
          "You're offline. Dashboards refresh by themselves when the connection is back.",
          {
            details: { offline: true },
          },
        );
      if (!entry.spec)
        throw new StruktError('INVALID_INPUT', entry.problem ?? 'This dashboard can’t be read.');
      const at = now();
      await refreshSources(plan(entry as DashboardEntry & { spec: DashboardSpec }, at), at);
      return viewOf(entry, now());
    },

    /**
     * You confirmed the dashboard's calls: each read-only source is approved as it is now. A
     * source refresh would never call (not read-only, no such tool, a model reading) is not.
     */
    async approve(input: z.input<typeof DashboardInput>): Promise<ApproveResult> {
      const { projectId, dashboardId } = DashboardInput.parse(input);
      const entry = await find(projectId, dashboardId);
      if (!entry.spec)
        throw new StruktError('INVALID_INPUT', entry.problem ?? 'This dashboard can’t be read.');
      const at = now();
      const out: ApproveResult = { approved: [], refused: [], waiting: [] };
      for (const p of plan(entry as DashboardEntry & { spec: DashboardSpec }, at)) {
        const prepared = await prepare(p, at);
        // A tool that isn't marked read-only has its own allow card: a plain confirm neither
        // covers it nor writes over the call you allowed.
        if (prepared.ok && p.source.tool && isUnmarkedTool(prepared.tool)) continue;
        if (!prepared.ok && prepared.state === 'unmarked') {
          out.waiting!.push(p.sourceId);
          continue;
        }
        if (!prepared.ok && prepared.state !== 'needs_approval' && prepared.state !== 'changed') {
          out.refused.push({ source: p.sourceId, reason: prepared.error });
          continue;
        }
        const server = deps.mcp.server(p.serverProject, p.source.server)!;
        const tool = p.source.tool
          ? ((await deps.mcp.listTools(p.serverProject, p.source.server)).find(
              (t) => t.name === p.source.tool,
            ) ?? null)
          : null;
        const hash = approvalHashOf(p, server, tool);
        db.insert(dashboardApprovals)
          .values({ scope: p.scope, dashboardId: p.entry.id, sourceId: p.sourceId, hash, approvedAt: at })
          .onConflictDoUpdate({
            target: [dashboardApprovals.scope, dashboardApprovals.dashboardId, dashboardApprovals.sourceId],
            set: { hash, approvedAt: at },
          })
          .run();
        // Due at once: the next tick fetches it.
        db.update(dashboardSources)
          .set({ retryAt: at, error: null, state: 'pending' })
          .where(
            and(
              eq(dashboardSources.scope, p.scope),
              eq(dashboardSources.dashboardId, p.entry.id),
              eq(dashboardSources.sourceId, p.sourceId),
            ),
          )
          .run();
        out.approved.push(p.sourceId);
      }
      if (!out.waiting!.length) delete out.waiting;
      return out;
    },

    /**
     * The exact call of a source whose tool the server doesn't mark read-only, for the card
     * that asks you to allow it. A tool marked destructive, or one marked read-only (confirm
     * the dashboard's calls instead), is refused.
     */
    async unmarkedCall(input: z.input<typeof UnmarkedCallInput>): Promise<UnmarkedCall> {
      const { projectId, dashboardId, sourceId } = UnmarkedCallInput.parse(input);
      const { p, server, tool } = await unmarkedOf(projectId, dashboardId, sourceId);
      const hash = approvalHashOf(p, server, tool);
      const approval = db
        .select({ hash: dashboardApprovals.hash })
        .from(dashboardApprovals)
        .where(
          and(
            eq(dashboardApprovals.scope, p.scope),
            eq(dashboardApprovals.dashboardId, p.entry.id),
            eq(dashboardApprovals.sourceId, p.sourceId),
          ),
        )
        .get();
      return {
        sourceId,
        serverId: p.source.server,
        server: server.displayName,
        project: p.entry.projectId === null ? (p.source.project ?? null) : null,
        tool: tool.name,
        description: tool.description ?? null,
        args: p.source.args,
        annotations: { ...(tool.annotations ?? {}) },
        hash,
        allowed: approval?.hash === UNMARKED_ALLOWANCE + hash,
      };
    },

    /**
     * You allowed one call of a tool that isn't marked read-only, after a card that said so:
     * refresh may make exactly this call. `hash` is the call the card showed; a call that
     * changed since is refused, and a change later asks again.
     */
    async allowUnmarked(input: z.input<typeof AllowUnmarkedInput>): Promise<{ allowed: string }> {
      const { projectId, dashboardId, sourceId, hash: shown } = AllowUnmarkedInput.parse(input);
      const { p, server, tool } = await unmarkedOf(projectId, dashboardId, sourceId);
      const hash = approvalHashOf(p, server, tool);
      if (hash !== shown)
        throw new StruktError('CONFLICT', 'This call changed since you looked at it. Look at it again.');
      const at = now();
      const allowance = UNMARKED_ALLOWANCE + hash;
      db.insert(dashboardApprovals)
        .values({
          scope: p.scope,
          dashboardId: p.entry.id,
          sourceId: p.sourceId,
          hash: allowance,
          approvedAt: at,
        })
        .onConflictDoUpdate({
          target: [dashboardApprovals.scope, dashboardApprovals.dashboardId, dashboardApprovals.sourceId],
          set: { hash: allowance, approvedAt: at },
        })
        .run();
      db.update(dashboardSources)
        .set({ retryAt: at, error: null, state: 'pending' })
        .where(
          and(
            eq(dashboardSources.scope, p.scope),
            eq(dashboardSources.dashboardId, p.entry.id),
            eq(dashboardSources.sourceId, p.sourceId),
          ),
        )
        .run();
      return { allowed: sourceId };
    },

    /**
     * Runs one source once and returns its rows, saving nothing ("Test this source" and the
     * builder's dry run). The same read-only rule applies; no confirmation is needed, since you
     * asked for this one call.
     */
    async test(input: {
      projectId: string | null;
      source: DashboardSource;
      vars?: Record<string, string | number | boolean>;
      /** Also hand back what the call gave, so a caller can try another way of reading it. */
      raw?: boolean;
    }): Promise<SourceTest> {
      if (network().offline) return { rows: [], truncated: false, error: "You're offline." };
      const at = now();
      const spec = {
        refresh: '5m',
        vars: input.vars ?? {},
        sources: { test: input.source },
        widgets: [],
      } as unknown as DashboardSpec;
      const p: Planned = {
        entry: { projectId: input.projectId, id: 'test', spec },
        sourceId: 'test',
        source: input.source,
        scope: scopeOf(input.projectId),
        serverProject: input.projectId ?? input.source.project ?? null,
        intervalMs: 0,
        vars: input.vars ?? {},
      };
      const prepared = await prepare(p, at);
      // A tool not marked read-only is sampled only as a call you allowed already, exactly as it
      // is, on a dashboard of this project (or Home): then this is that same call once more.
      if (!prepared.ok && prepared.state === 'unmarked') {
        const server = deps.mcp.server(p.serverProject, p.source.server);
        const tool =
          server && input.source.tool
            ? ((await deps.mcp.listTools(p.serverProject, p.source.server)).find(
                (t) => t.name === input.source.tool,
              ) ?? null)
            : null;
        const allowance = server && tool ? UNMARKED_ALLOWANCE + approvalHashOf(p, server, tool) : null;
        const allowedBefore =
          allowance !== null &&
          db
            .select({ hash: dashboardApprovals.hash })
            .from(dashboardApprovals)
            .where(and(eq(dashboardApprovals.scope, p.scope), eq(dashboardApprovals.hash, allowance)))
            .get() !== undefined;
        if (!allowedBefore)
          return {
            rows: [],
            truncated: false,
            error: `${input.source.tool} isn't marked read-only, so it is sampled only after you allow this exact call on the dashboard.`,
            refused: true,
            unmarked: true,
          };
      } else if (!prepared.ok && prepared.state !== 'needs_approval' && prepared.state !== 'changed')
        return {
          rows: [],
          truncated: false,
          error: prepared.error,
          ...(prepared.state === 'refused' ? { refused: true } : {}),
        };
      const server = deps.mcp.server(p.serverProject, p.source.server)!;
      if (!allowed(server.key, at))
        return {
          rows: [],
          truncated: false,
          error: `${server.displayName} asked to slow down. Try again in a minute.`,
        };
      try {
        const result = await call(
          p,
          { ok: true, server, tool: null, approvalHash: '', callKey: prepared.callKey },
          at,
        );
        const raw = input.raw
          ? { raw: { text: result.text.slice(0, MAX_RAW_TEXT), structured: result.structured } }
          : {};
        const read = await readSource(p, result, false);
        if (!read.ok) return { rows: [], truncated: false, error: read.error, ...raw };
        return { rows: read.rows, truncated: read.truncated, error: null, ...raw };
      } catch (error) {
        return { rows: [], truncated: false, error: messageOf(error) };
      }
    },

    /**
     * You changed the range or a filter in the dashboard's header: your choice is kept on this
     * Mac, and its sources are due at once. Only values a control offers are kept. The spec's
     * defaults stay as they are, and approvals too: the calls' arguments are the ones you confirmed.
     */
    async setView(input: z.input<typeof SetViewInput>): Promise<DashboardView> {
      const { projectId, dashboardId, vars } = SetViewInput.parse(input);
      const entry = await find(projectId, dashboardId);
      if (!entry.spec)
        throw new StruktError('INVALID_INPUT', entry.problem ?? 'This dashboard can’t be read.');
      const controls = entry.spec.controls ?? [];
      const next: Record<string, string> = {};
      for (const [k, v] of Object.entries(chosenOf(projectId, dashboardId)))
        if (typeof v === 'string') next[k] = v;
      for (const [name, value] of Object.entries(vars)) {
        const control = controls.find((c) => c.var === name);
        if (!control) throw new StruktError('INVALID_INPUT', `This dashboard has no control for ${name}.`);
        if (value === null || value === entry.spec.vars[name]) {
          delete next[name];
          continue;
        }
        if (!controlAllows(control, value))
          throw new StruktError('INVALID_INPUT', `${control.label} doesn’t offer ${value || 'All'}.`);
        next[name] = value;
      }
      const at = now();
      const scope = scopeOf(projectId);
      if (Object.keys(next).length)
        db.insert(dashboardViews)
          .values({ scope, dashboardId, vars: next, updatedAt: at })
          .onConflictDoUpdate({
            target: [dashboardViews.scope, dashboardViews.dashboardId],
            set: { vars: next, updatedAt: at },
          })
          .run();
      else
        db.delete(dashboardViews)
          .where(and(eq(dashboardViews.scope, scope), eq(dashboardViews.dashboardId, dashboardId)))
          .run();
      // Its calls changed with the choice: due at once.
      db.update(dashboardSources)
        .set({ retryAt: at })
        .where(and(eq(dashboardSources.scope, scope), eq(dashboardSources.dashboardId, dashboardId)))
        .run();
      return viewOf(entry, at);
    },

    /** The scheduler's step: refreshes every source that is due. Never overlaps itself. */
    tick(at: number = now()): Promise<void> {
      running ??= tick(at).finally(() => {
        running = null;
      });
      return running;
    },
  };
  return service;
}

export type DashboardsService = ReturnType<typeof createDashboards>;

function messageOf(error: unknown): string {
  if (error instanceof TemplateError) return error.message;
  if (error instanceof Error) return error.message;
  return String(error);
}
