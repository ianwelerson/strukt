/**
 * A published dashboard's live sources. Each source is one watched call of the viewer's connector,
 * refreshed on the source's interval. A result goes through Strukt's engine (the read rule, the
 * renames and links), a `model` source through a model call, and a `keep` source into the
 * viewer's private history. Time templates are filled per hour, so a watched call keeps one
 * identity between refreshes. A changed var re-registers only the calls it changes.
 *
 * No DOM here: the page renders the snapshot this hands to `onChange`.
 */
import { stableJson, type TemplateEnv } from '@strukt/core/dashboards/templates';
import type { ReadOutcome } from '@strukt/core/dashboards/read';
import {
  addKept,
  argsOf,
  emptySource,
  hourOf,
  intervalOf,
  keptRows,
  modelRequest,
  rawOf,
  rowsOfModel,
  rowsOfResult,
  type KeptRefresh,
  type SourceState,
} from '@strukt/skills-shared/page-engine';
import type { DashboardSource, DashboardSpec } from '@strukt/shared/browser';
import { failureOf, readFailure, type CallFailure } from './problems';
import type { DbApi, McpApi, McpError, SampleApi, ToolResult, WatchEvent } from './runtime';

/** What the skill embeds in a page next to the spec. */
export interface PageData {
  /** The spec after the skill parsed it: defaults filled in. */
  spec: DashboardSpec;
  /** Spec server id to the connector a viewer reads: `Linear`, or `host:acme-ops`. */
  connectors: Record<string, string>;
  /** The project's environments by lowercase name, for `{{env.Main.url}}`. */
  env?: Record<string, TemplateEnv>;
  build: { skill: string; engine: string; specPath: string; specHash: string; builtAt: string };
}

export interface LiveSnapshot {
  sources: Record<string, SourceState>;
  refreshing: boolean;
}

export interface LiveDeps {
  data: PageData;
  mcp: McpApi;
  sample?: SampleApi | null;
  /** The viewer's private db folder (`data/users/<id>`), for `keep` sources. */
  keepStore?: { db: DbApi; userId: string } | null;
  vars: Record<string, string | number | boolean>;
  runPattern: (text: string, pattern: string) => Promise<ReadOutcome>;
  onChange: (snapshot: LiveSnapshot) => void;
  now?: () => number;
  /** Timers, so tests run the hour turn and retries without waiting. */
  timers?: {
    setInterval: (fn: () => void, ms: number) => unknown;
    clearInterval: (id: unknown) => void;
    setTimeout: (fn: () => void, ms: number) => unknown;
  };
  random?: () => number;
}

/** The fastest a watched call is checked for a new hour. */
export const HOUR_CHECK_MS = 60_000;
/** The cache keeps a result at least this long, so a reopened page shows data at once. */
export const MIN_GC_MS = 10 * 60_000;

/** A watched call's identity: the connector, the tool and the filled-in arguments. */
export const callKeyOf = (connector: string, tool: string, args: unknown) =>
  `${connector}\u0000${tool}\u0000${stableJson(args as never)}`;

const SAMPLE_INSTRUCTIONS = (system: string, prompt: string, schema: unknown) =>
  `${system}\n\nThe JSON Schema your answer follows:\n${JSON.stringify(schema)}\n\n${prompt}`;

/** A model's answer without the code fence some answers come in. */
const unfenced = (text: string) =>
  text
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '');

export function createLive(deps: LiveDeps) {
  const { data, mcp } = deps;
  const spec = data.spec;
  const now = deps.now ?? Date.now;
  const timers = deps.timers ?? {
    setInterval: (fn: () => void, ms: number) => setInterval(fn, ms),
    clearInterval: (id: unknown) => clearInterval(id as ReturnType<typeof setInterval>),
    setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms),
  };
  const random = deps.random ?? Math.random;
  let vars = { ...deps.vars };
  const ids = Object.keys(spec.sources);
  const sources: Record<string, SourceState> = Object.fromEntries(
    ids.map((id) => [id, emptySource(intervalOf(spec, spec.sources[id]!))]),
  );
  const watches = new Map<string, { key: string; stop: () => void }>();
  /** Results arrive out of order across awaits: only the newest of a source lands. */
  const seq: Record<string, number> = {};
  const retried = new Set<string>();
  const history: Record<string, KeptRefresh[]> = {};
  const lastModelRaw: Record<string, string> = {};
  let refreshing = false;
  let timer: unknown = null;
  let stopped = false;
  let lastHour = hourOf(now());

  const emit = () => deps.onChange({ sources: { ...sources }, refreshing });

  const connectorOf = (id: string) => data.connectors[spec.sources[id]!.server];

  function set(id: string, patch: Partial<SourceState>) {
    sources[id] = { ...sources[id]!, ...patch };
  }

  function fail(id: string, failure: CallFailure) {
    set(
      id,
      failure.drop
        ? { problem: failure.problem, rows: null, at: null, truncated: false }
        : { problem: failure.problem },
    );
  }

  function callOf(id: string) {
    const source = spec.sources[id]!;
    const connector = connectorOf(id);
    if (!connector || !source.tool) return null;
    try {
      const args = argsOf(source, { now: now(), vars, ...(data.env ? { env: data.env } : {}) });
      return { connector, tool: source.tool, args, key: callKeyOf(connector, source.tool, args) };
    } catch (error) {
      return { error: (error as Error).message };
    }
  }

  async function rowsFrom(id: string, source: DashboardSource, result: ToolResult) {
    const raw = rawOf(result);
    if (source.read.from === 'text-pattern')
      return rowsOfResult(source, raw, await deps.runPattern(raw.text, source.read.pattern));
    if (source.read.from !== 'model') return rowsOfResult(source, raw);
    // A model reading runs only when the result changed; otherwise the rows stay.
    const rawKey = stableJson({ text: raw.text, structured: (raw.structured ?? null) as never });
    if (lastModelRaw[id] === rawKey && sources[id]!.rows)
      return { ok: true as const, rows: sources[id]!.rows!, truncated: sources[id]!.truncated };
    if (!deps.sample)
      return {
        ok: false as const,
        error: 'This source is read with AI, and Claude can’t answer on this page.',
      };
    const req = modelRequest(source, raw);
    const answer = await deps.sample(
      [{ role: 'user', content: SAMPLE_INSTRUCTIONS(req.system, req.prompt, req.schema) }],
      {
        modelTier: 'quick',
        cache: true,
      },
    );
    const out = rowsOfModel(source, unfenced(answer.text));
    if (out.ok) lastModelRaw[id] = rawKey;
    return out;
  }

  async function onResult(id: string, result: ToolResult) {
    const mine = (seq[id] = (seq[id] ?? 0) + 1);
    const source = spec.sources[id]!;
    const connector = connectorOf(id)!;
    if (result.isError) {
      const text = rawOf(result).text;
      fail(id, failureOf({ code: 'tool_error', message: text }, connector));
      emit();
      return;
    }
    const at = result.cache?.storedAt ?? now();
    let out: Awaited<ReturnType<typeof rowsFrom>>;
    try {
      out = await rowsFrom(id, source, result);
    } catch (error) {
      const code = (error as { code?: string }).code;
      out = {
        ok: false,
        error:
          code === 'rate_limited'
            ? 'Claude asked to slow down. The rows come back on the next refresh.'
            : 'Claude couldn’t read this result.',
      };
    }
    if (stopped || mine !== seq[id]) return;
    if (!out.ok) {
      fail(id, readFailure(out.error));
      emit();
      return;
    }
    retried.delete(id);
    if (source.keep) {
      history[id] = addKept(history[id] ?? [], out.rows, at, source.keep);
      const kept = keptRows(history[id]!);
      set(id, { rows: kept.rows, truncated: out.truncated || kept.truncated, at, problem: null });
      void saveKept(id);
    } else set(id, { rows: out.rows, truncated: out.truncated, at, problem: null });
    emit();
  }

  function onError(id: string, error: McpError) {
    seq[id] = (seq[id] ?? 0) + 1;
    const failure = failureOf(error, connectorOf(id)!);
    fail(id, failure);
    emit();
    if (failure.retry && !retried.has(id)) {
      retried.add(id);
      const wait = Math.max(error.retryAfterMs ?? 0, 2_000 + random() * 3_000);
      timers.setTimeout(() => void callOnce(id), wait);
    }
  }

  const handler = (id: string) => (event: WatchEvent) => {
    if (stopped) return;
    if (event.type === 'data') void onResult(id, event.result);
    else onError(id, event.error);
  };

  /** Registers each source's watch, or re-registers the ones whose call changed. */
  function sync() {
    for (const id of ids) {
      const call = callOf(id);
      if (!call) {
        const server = spec.sources[id]!.server;
        set(id, {
          problem: {
            kind: 'not_connected',
            reason: `No connector is set for ${server}. Publish the page again from the skill.`,
            fix: 'wait',
            fixLabel: 'Republish it',
          },
          rows: null,
        });
        continue;
      }
      if ('error' in call) {
        set(id, { problem: readFailure(call.error!).problem, rows: null });
        continue;
      }
      const current = watches.get(id);
      if (current?.key === call.key) continue;
      current?.stop();
      const every = sources[id]!.intervalMs;
      const stop = mcp.watchTool(call.connector, call.tool, call.args, handler(id), {
        refetchInterval: every,
        cache: { staleTime: every, gcTime: Math.max(every * 2, MIN_GC_MS) },
      });
      watches.set(id, { key: call.key, stop });
    }
    emit();
  }

  /** One call of a source now, past the cache: Refresh now, a retry, or Allow. */
  async function callOnce(id: string) {
    const call = callOf(id);
    if (!call || 'error' in call) return;
    const every = sources[id]!.intervalMs;
    try {
      const result = await mcp.callTool(call.connector, call.tool, call.args, {
        cache: { refresh: true, staleTime: every, gcTime: Math.max(every * 2, MIN_GC_MS) },
      });
      await onResult(id, { ...result, cache: { storedAt: now() } });
    } catch (error) {
      const e = error as Partial<McpError>;
      onError(id, { code: e.code ?? 'upstream_error', message: e.message ?? String(error) });
    }
  }

  const keepDoc = (id: string) =>
    deps.keepStore!.db.doc(`data/users/${deps.keepStore!.userId}/keep-${spec.id}-${id}`);

  async function loadKept() {
    if (!deps.keepStore) return;
    await Promise.all(
      ids
        .filter((id) => spec.sources[id]!.keep)
        .map(async (id) => {
          try {
            const snap = await keepDoc(id).get();
            const refreshes = snap.exists ? (snap.data()?.refreshes as KeptRefresh[] | undefined) : undefined;
            if (!Array.isArray(refreshes) || !refreshes.length) return;
            history[id] = refreshes;
            const kept = keptRows(refreshes);
            set(id, { rows: kept.rows, truncated: kept.truncated, at: refreshes.at(-1)!.at });
          } catch {
            // History is a convenience: the page works from the next refresh.
          }
        }),
    );
  }

  const saving: Record<string, Promise<void> | undefined> = {};
  async function saveKept(id: string) {
    if (!deps.keepStore) return;
    // One write at a time per document: the next waits for the last.
    const prev = saving[id] ?? Promise.resolve();
    saving[id] = prev.then(() =>
      keepDoc(id)
        .set({ refreshes: history[id] ?? [] })
        .catch(() => undefined),
    );
    await saving[id];
  }

  return {
    async start() {
      await loadKept();
      if (stopped) return;
      sync();
      timer = timers.setInterval(() => {
        if (hourOf(now()) !== lastHour) {
          lastHour = hourOf(now());
          sync();
        }
      }, HOUR_CHECK_MS);
    },
    stop() {
      stopped = true;
      for (const w of watches.values()) w.stop();
      watches.clear();
      if (timer !== null) timers.clearInterval(timer);
    },
    /** New values for the range and filter bar: only calls that change are watched again. */
    setVars(next: Record<string, string | number | boolean>) {
      vars = { ...next };
      sync();
    },
    async refreshNow() {
      refreshing = true;
      emit();
      await Promise.all(ids.map((id) => callOnce(id)));
      refreshing = false;
      emit();
    },
    /** Allow: one call of each source waiting on the viewer, which asks them. */
    async allow() {
      await Promise.all(
        ids.filter((id) => sources[id]!.problem?.kind === 'needs_approval').map((id) => callOnce(id)),
      );
    },
    snapshot: (): LiveSnapshot => ({ sources: { ...sources }, refreshing }),
    /** For tests: the watched calls by source. */
    watched: () => Object.fromEntries([...watches].map(([id, w]) => [id, w.key])),
  };
}

export type Live = ReturnType<typeof createLive>;
