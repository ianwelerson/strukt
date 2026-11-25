import { and, calls, eq, gte, inArray, lt, or, sql, type CallRow, type Database } from '@strukt/db';
import type {
  AgentAccount,
  CallEnd,
  CallHandle,
  CallKind,
  CallRecorder,
  CallStart,
  RateLimitReading,
  TokenUsage,
} from '@strukt/providers';
import { newId, redactText, type Logger } from '@strukt/shared';

/** The Live flow's window: calls now, and calls in the last 15 minutes. */
export const FLOW_WINDOW_MS = 15 * 60_000;
/** A call that ended this recently still counts as "now", so short calls are seen. */
export const LIVE_MS = 5_000;
/** Tool, MCP and API calls are kept this long; turns and model calls stay for the usage report. */
export const CALL_KEEP_MS = 30 * 24 * 60 * 60_000;

/** Kinds that reach a service outside the Mac (built-in tools run locally). */
const SERVICE_KINDS: CallKind[] = ['turn', 'model', 'mcp', 'api'];

const LABELS: Record<string, string> = {
  claude: 'Claude API',
  github: 'GitHub',
  linear: 'Linear',
  jira: 'Jira',
};

/** A service's name as Activity shows it. */
export function serviceLabel(service: string, displayName?: string): string {
  if (service.startsWith('mcp:')) return service.slice(4);
  return LABELS[service] ?? displayName ?? service;
}

export interface ServiceFlow {
  service: string;
  label: string;
  /** `mcp` for MCP servers, `model` for AI providers, `api` for trackers and code hosts. */
  kind: 'model' | 'mcp' | 'api';
  /** Calls started in the window. */
  calls: number;
  running: number;
  errors: number;
  lastAt: number | null;
  /** Average time to the first token, for model calls that report it. */
  firstByteMs: number | null;
  /** Calls per model in the window. */
  models: Record<string, number>;
  /** Who used it: space ids, plus `home`, `review` or `strukt`. */
  usedBy: string[];
  /** The newest call's name ("Checks for #88"). */
  lastName: string | null;
  rateLimit: RateLimitReading | null;
}

export interface FlowLink {
  /** A space id, or `home`, `review`, `strukt` for calls that aren't a space's. */
  from: string;
  service: string;
  /** A call is running now (or ended in the last few seconds). */
  live: boolean;
  calls: number;
}

export interface SpaceFlow {
  spaceId: string;
  /** What runs now: the turn and its open tool calls. */
  running: { kind: CallKind; service: string; name: string; startedAt: number }[];
  /** The newest tool call, running or not. */
  lastTool: string | null;
  turns: number;
}

export interface Flow {
  at: number;
  windowMs: number;
  services: ServiceFlow[];
  links: FlowLink[];
  spaces: SpaceFlow[];
  /** Tokens and estimated cost since midnight, per space id (or `home`, `review`, `strukt`). */
  today: Record<string, { tokens: number; costUsd: number; models: string[] }>;
}

/** A failed call's reason in the warning line is cut to this many characters. */
export const FAILED_CALL_REASON_MAX = 160;
/** The same failed MCP or API call (service and error) is logged at most this often. */
export const FAILED_CALL_LOG_EVERY_MS = 60_000;

export interface CallsOptions {
  now?: () => number;
  /**
   * Where failed MCP and API calls are logged at warn, so diagnostics see an outage's cause.
   * The same service and error is logged once a minute, with how many were left out.
   */
  log?: Pick<Logger, 'warn'>;
  /** Services shown even when idle (the connected providers), with their names. */
  known?: () => { service: string; displayName?: string; kind?: ServiceFlow['kind'] }[];
}

const fromOf = (r: Pick<CallRow, 'spaceId' | 'purpose'>) => r.spaceId ?? r.purpose;
const kindOf = (k: CallKind): ServiceFlow['kind'] => (k === 'mcp' ? 'mcp' : k === 'api' ? 'api' : 'model');

/** Stores calls and answers what Activity asks about them. */
export function createCalls(database: Database, options: CallsOptions = {}) {
  const { db } = database;
  const now = options.now ?? Date.now;
  const limits = new Map<string, RateLimitReading>();
  const accounts = new Map<string, AgentAccount & { at: number }>();
  const failures = new Map<string, { at: number; skipped: number }>();

  /** Logs a failed MCP or API call: the server or source, the call and the redacted error. */
  function logFailure(call: CallStart, error: string | undefined, at: number): void {
    if (!options.log || (call.kind !== 'mcp' && call.kind !== 'api')) return;
    const message = redactText(error ?? 'it failed').slice(0, 500);
    const key = `${call.service}|${message}`;
    const last = failures.get(key);
    if (last && at - last.at < FAILED_CALL_LOG_EVERY_MS) {
      last.skipped++;
      return;
    }
    failures.set(key, { at, skipped: 0 });
    // Old keys go, so a long outage with changing errors can't grow the map without bound.
    if (failures.size > 200)
      for (const [k, v] of failures) if (at - v.at >= FAILED_CALL_LOG_EVERY_MS) failures.delete(k);
    const mcp = call.kind === 'mcp';
    const name = redactText(call.name).slice(0, 120);
    // Short and redacted, under names the diagnostics recorder keeps: the server (or source),
    // the tool (or call) and the reason. The daemon log has the longer error too.
    options.log.warn(
      {
        ...(mcp
          ? { server: call.service.replace(/^mcp:/, ''), tool: name }
          : { source: call.service, call: name }),
        reason: message.slice(0, FAILED_CALL_REASON_MAX),
        ...(message.length > FAILED_CALL_REASON_MAX ? { error: message } : {}),
        ...(last?.skipped ? { repeated: last.skipped } : {}),
      },
      mcp ? 'MCP call failed' : 'API call failed',
    );
  }

  // Calls still marked running belong to a run that ended without closing them.
  db.update(calls)
    .set({ outcome: 'interrupted', endedAt: sql`coalesce(${calls.endedAt}, ${calls.startedAt})` })
    .where(eq(calls.outcome, 'running'))
    .run();

  const recorder: CallRecorder = {
    start(call: CallStart): CallHandle {
      const id = newId('call');
      const startedAt = call.at ?? now();
      db.insert(calls)
        .values({
          id,
          kind: call.kind,
          service: call.service,
          name: redactText(call.name).slice(0, 200),
          purpose: call.purpose ?? (call.spaceId ? 'space' : 'strukt'),
          spaceId: call.spaceId ?? null,
          projectId: call.projectId ?? null,
          turnId: call.turnId ?? null,
          model: call.model ?? null,
          startedAt,
        })
        .run();
      let ended = false;
      let first = false;
      return {
        id,
        firstByte(at = now()) {
          if (first || ended) return;
          first = true;
          db.update(calls)
            .set({ firstByteMs: Math.max(0, at - startedAt) })
            .where(eq(calls.id, id))
            .run();
        },
        end(result: CallEnd) {
          if (ended) return;
          ended = true;
          if (result.outcome === 'error') logFailure(call, result.error, result.at ?? now());
          db.update(calls)
            .set({
              outcome: result.outcome,
              endedAt: result.at ?? now(),
              ...(result.usage
                ? { usage: result.usage as unknown as Record<string, Record<string, number>> }
                : {}),
              ...(result.costUsd !== undefined ? { costUsd: result.costUsd } : {}),
              ...(result.error ? { error: redactText(result.error).slice(0, 2000) } : {}),
            })
            .where(eq(calls.id, id))
            .run();
        },
      };
    },
    rateLimit(reading) {
      limits.set(`${reading.service}|${reading.model ?? ''}`, reading);
    },
    account(service, account) {
      accounts.set(service, { ...account, at: now() });
    },
  };

  /** The newest rate-limit reading for a service (any model), within the last hour. */
  function rateLimitOf(service: string, at = now()): RateLimitReading | null {
    let best: RateLimitReading | null = null;
    for (const r of limits.values())
      if (r.service === service && at - r.at < 60 * 60_000 && (!best || r.at > best.at)) best = r;
    return best;
  }

  return {
    ...recorder,
    recorder,
    rateLimitOf,
    rateLimits: (): RateLimitReading[] => [...limits.values()].sort((a, b) => b.at - a.at),
    /** The account each provider last read (plan and usage windows), with when. */
    accountOf: (service: string): (AgentAccount & { at: number }) | null => accounts.get(service) ?? null,

    /** Calls in a time range, newest first. */
    list(
      query: {
        since?: number;
        until?: number;
        spaceId?: string;
        kinds?: CallKind[];
        outcome?: CallRow['outcome'];
        limit?: number;
      } = {},
    ) {
      const where = [
        query.since !== undefined ? gte(calls.startedAt, query.since) : undefined,
        query.until !== undefined ? lt(calls.startedAt, query.until) : undefined,
        query.spaceId ? eq(calls.spaceId, query.spaceId) : undefined,
        query.kinds?.length ? inArray(calls.kind, query.kinds) : undefined,
        query.outcome ? eq(calls.outcome, query.outcome) : undefined,
      ].filter(Boolean);
      return db
        .select()
        .from(calls)
        .where(where.length ? and(...(where as never[])) : undefined)
        .orderBy(sql`${calls.startedAt} desc`)
        .limit(query.limit ?? 500)
        .all();
    },

    /** The Live flow: services, who calls them, and what each space runs right now. */
    flow(input: { windowMs?: number } = {}): Flow {
      const at = now();
      const windowMs = input.windowMs ?? FLOW_WINDOW_MS;
      const since = at - windowMs;
      const rows = db
        .select()
        .from(calls)
        .where(or(gte(calls.startedAt, since), eq(calls.outcome, 'running')))
        .orderBy(sql`${calls.startedAt} desc`)
        .limit(5000)
        .all();
      const isLive = (r: CallRow) => r.outcome === 'running' || (r.endedAt ?? 0) >= at - LIVE_MS;

      const services = new Map<string, ServiceFlow>();
      const service = (id: string, kind: ServiceFlow['kind'], displayName?: string): ServiceFlow => {
        let s = services.get(id);
        if (!s) {
          s = {
            service: id,
            label: serviceLabel(id, displayName),
            kind,
            calls: 0,
            running: 0,
            errors: 0,
            lastAt: null,
            firstByteMs: null,
            models: {},
            usedBy: [],
            lastName: null,
            rateLimit: rateLimitOf(id, at),
          };
          services.set(id, s);
        }
        return s;
      };
      for (const k of options.known?.() ?? []) service(k.service, k.kind ?? 'model', k.displayName);

      const links = new Map<string, FlowLink>();
      const firstBytes = new Map<string, number[]>();
      const spaces = new Map<string, SpaceFlow>();
      for (const r of rows) {
        if (r.spaceId) {
          let sp = spaces.get(r.spaceId);
          if (!sp) {
            sp = { spaceId: r.spaceId, running: [], lastTool: null, turns: 0 };
            spaces.set(r.spaceId, sp);
          }
          if (r.outcome === 'running')
            sp.running.push({ kind: r.kind, service: r.service, name: r.name, startedAt: r.startedAt });
          if ((r.kind === 'tool' || r.kind === 'mcp') && sp.lastTool === null) sp.lastTool = r.name;
          if (r.kind === 'turn' && r.startedAt >= since) sp.turns++;
        }
        if (!SERVICE_KINDS.includes(r.kind)) continue;
        const s = service(r.service, kindOf(r.kind));
        if (r.startedAt >= since) s.calls++;
        if (r.outcome === 'running') s.running++;
        if (r.outcome === 'error') s.errors++;
        if (s.lastAt === null || r.startedAt > s.lastAt) {
          s.lastAt = r.startedAt;
          s.lastName = r.name;
        }
        if (r.model) s.models[r.model] = (s.models[r.model] ?? 0) + 1;
        if (r.firstByteMs !== null)
          firstBytes.set(r.service, [...(firstBytes.get(r.service) ?? []), r.firstByteMs]);
        const from = fromOf(r);
        if (!s.usedBy.includes(from)) s.usedBy.push(from);
        const key = `${from}|${r.service}`;
        const link = links.get(key) ?? { from, service: r.service, live: false, calls: 0 };
        link.calls++;
        link.live ||= isLive(r);
        links.set(key, link);
      }
      const today: Flow['today'] = {};
      const midnight = new Date(at).setHours(0, 0, 0, 0);
      for (const r of db
        .select({
          spaceId: calls.spaceId,
          purpose: calls.purpose,
          usage: calls.usage,
          costUsd: calls.costUsd,
        })
        .from(calls)
        .where(and(gte(calls.startedAt, midnight), inArray(calls.kind, ['turn', 'model'])))
        .all()) {
        const t = (today[fromOf(r)] ??= { tokens: 0, costUsd: 0, models: [] });
        t.costUsd += r.costUsd;
        for (const [model, u] of Object.entries(r.usage)) {
          t.tokens += (u.input ?? 0) + (u.output ?? 0) + (u.cacheRead ?? 0) + (u.cacheWrite ?? 0);
          if (!t.models.includes(model)) t.models.push(model);
        }
      }
      for (const [id, list] of firstBytes)
        services.get(id)!.firstByteMs = Math.round(list.reduce((a, b) => a + b, 0) / list.length);
      return {
        at,
        windowMs,
        services: [...services.values()].sort(
          (a, b) => b.running - a.running || b.calls - a.calls || a.label.localeCompare(b.label),
        ),
        links: [...links.values()],
        spaces: [...spaces.values()],
        today,
      };
    },

    /** Removes tool, MCP and API calls older than a month. */
    prune(at = now()): number {
      return db
        .delete(calls)
        .where(and(inArray(calls.kind, ['tool', 'mcp', 'api']), lt(calls.startedAt, at - CALL_KEEP_MS)))
        .run().changes;
    },
  };
}
export type CallsService = ReturnType<typeof createCalls>;

/** Adds token counts per model (for report rows). */
export function sumUsage(rows: Record<string, Record<string, number>>[]): Record<string, TokenUsage> {
  const out: Record<string, TokenUsage> = {};
  for (const usage of rows)
    for (const [model, u] of Object.entries(usage)) {
      const t = (out[model] ??= { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
      t.input += u.input ?? 0;
      t.output += u.output ?? 0;
      t.cacheRead += u.cacheRead ?? 0;
      t.cacheWrite += u.cacheWrite ?? 0;
    }
  return out;
}
