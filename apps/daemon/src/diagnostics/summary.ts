import type { DiagnosticsRecord } from './store';
import { median, round1, slope } from './stats';

/**
 * The summary of a window of samples (ADR 0033): what `strukt diagnostics summary` prints and
 * the export starts with. It does the counting, so whoever reads it (you, or the small model in
 * the diagnostics session) only has to judge.
 */
export interface DiagnosticsSummary {
  from: number;
  to: number;
  samples: number;
  /** The span the samples cover. */
  coveredMs: number;
  intervalMs: number | null;
  paused: { at: number; reason: string }[];
  /** Times the Mac slept, and timings left out of the stats because they spanned a sleep. */
  sleeps: { from: number; to: number; ms: number }[];
  spannedSleep: number;
  recordings: { started: number[]; stopped: { at: number; reason: string }[] };
  trends: Trend[];
  spikes: Spike[];
  errors: ErrorLine[];
  procedures: Latency[];
  calls: (Latency & { kind: string; service: string; tool?: string; errorRate: number })[];
  turns: TurnRow[];
  housekeeping: Latency[];
  window: WindowSummary | null;
  governor: GovernorSummary;
  crashes: {
    recovered: number;
    stepFailures: number;
    stepTimeouts: number;
    housekeepingFailures: number;
    editorRestarts: number;
    warnLines: number;
    errorLines: number;
  };
  overhead: { sampleMs: number; sampleMsMax: number; cpuMs: number; cpuShare: number; bytesPerHour: number };
  /** Code mode's runs (ADR 0061). Null when none ran in the window. */
  codeRuns: CodeRunsSummary | null;
}

export interface CodeRunsSummary {
  runs: number;
  /** Runs by how they ended: ok, error (the code threw), timeout, stopped, sandbox_failed, crashed. */
  outcomes: Record<string, number>;
  purposes: Record<string, number>;
  calls: number;
  failedCalls: number;
  refusedCalls: number;
  maxCalls: number;
  avgMs: number;
  maxMs: number;
  avgStartMs: number;
  maxStartMs: number;
  waitMs: number;
  cut: number;
  maxConcurrent: number;
  /** Runs the engine failed (sandbox didn't start, crashed or timed out), not the code's own errors. */
  failed: number;
  /** A sandbox start slower than a second: the engine or the Mac was busy. */
  slowStart: boolean;
}

/** Sums each sample's code runs. */
function codeRunsOf(samples: Sample[]): CodeRunsSummary | null {
  const rows = samples.map((x) => obj(x.codeRuns)).filter((r) => (num(r.runs) ?? 0) > 0);
  if (!rows.length) return null;
  const add = (into: Record<string, number>, from: unknown) => {
    for (const [k, v] of Object.entries(obj(from))) if (typeof v === 'number') into[k] = (into[k] ?? 0) + v;
  };
  const sum = (k: string) => rows.reduce((n, r) => n + (num(r[k]) ?? 0), 0);
  const most = (k: string) => rows.reduce((n, r) => Math.max(n, num(r[k]) ?? 0), 0);
  const outcomes: Record<string, number> = {};
  const purposes: Record<string, number> = {};
  for (const r of rows) {
    add(outcomes, r.outcomes);
    add(purposes, r.purposes);
  }
  const runs = sum('runs');
  const maxStartMs = most('maxStartMs');
  return {
    runs,
    outcomes,
    purposes,
    calls: sum('calls'),
    failedCalls: sum('failedCalls'),
    refusedCalls: sum('refusedCalls'),
    maxCalls: most('maxCalls'),
    avgMs: runs ? Math.round(sum('totalMs') / runs) : 0,
    maxMs: most('maxMs'),
    avgStartMs: runs ? Math.round(sum('totalStartMs') / runs) : 0,
    maxStartMs,
    waitMs: sum('waitMs'),
    cut: sum('cut'),
    maxConcurrent: most('maxConcurrent'),
    failed: (outcomes.sandbox_failed ?? 0) + (outcomes.crashed ?? 0) + (outcomes.timeout ?? 0),
    slowStart: maxStartMs > 1000,
  };
}

export interface Trend {
  series: string;
  unit: string;
  first: number;
  last: number;
  min: number;
  max: number;
  /** Fitted growth per hour (on the low points, for memory a collector frees in bursts). */
  perHour: number;
  /** Above the growth thresholds, over at least 30 minutes and 10 samples. */
  flagged: boolean;
}

export interface Spike {
  series: string;
  unit: string;
  at: number;
  value: number;
  /** The series' median over the window. */
  usual: number;
  /** What was happening in that sample. */
  activity: {
    events: Record<string, number>;
    procedures: { path: string; p95: number; count: number }[];
    level: string | null;
    freePct: number | null;
  };
}

export interface ErrorLine {
  fingerprint: string;
  level: string;
  count: number;
  firstAt: number;
  lastAt: number;
  example: Record<string, unknown>;
}

export interface Latency {
  name: string;
  count: number;
  errors: number;
  /** Count-weighted middle of the samples' p50s. */
  p50: number;
  /** The median of the samples' p95s: a typical slow end. */
  p95: number;
  /** The worst sample's p95. */
  worstP95: number;
  max: number;
  /** Over its budget. */
  slow: boolean;
}

export interface TurnRow {
  spaceId: string | null;
  purpose: string;
  count: number;
  errors: number;
  interrupted: number;
  avgMs: number;
  maxMs: number;
  tokens: Record<string, number>;
}

export interface WindowSummary {
  reports: number;
  longTasks: { count: number; totalMs: number; maxMs: number };
  stalls: { count: number; maxMs: number };
  switches: Latency[];
  ipc: Latency[];
  latest: { domNodes: number | null; heapMb: number | null; listeners: number | null };
}

export interface GovernorSummary {
  /** Minutes at each memory level. */
  minutesAt: Record<string, number>;
  levelChanges: number;
  decisions: {
    at: number;
    type: string;
    subjectId: string | null;
    level: string | null;
    freePct: number | null;
    data: Record<string, unknown>;
  }[];
  /** Decisions or states that look off, in words, each with its time. */
  questionable: { at: number; note: string }[];
}

type Sample = DiagnosticsRecord & Record<string, unknown>;
type Row = Record<string, unknown>;

const MB = 1024 * 1024;
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const obj = (v: unknown): Row => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Row) : {});
const arr = (v: unknown): Row[] => (Array.isArray(v) ? (v as Row[]) : []);

interface SeriesDef {
  name: string;
  unit: string;
  get(s: Sample): number | null;
  /** Growth thresholds: per hour and over the window. Missing: not a growth series. */
  grows?: { perHour: number; total: number };
  /** Fit on the lowest value of each 5 samples (garbage-collected memory). */
  floor?: boolean;
  /** Spike rule: at least this value, and far above the median. */
  spikeAt?: number;
}

const groupBytes = (s: Sample, kind: string) => {
  const list = arr(s.processes).filter((p) => p.kind === kind);
  return list.length ? list.reduce((n, p) => n + (num(p.bytes) ?? 0), 0) / MB : null;
};
const switchOf = (s: Sample, kind: string, field: 'p50' | 'max') => {
  const list = arr(obj(s.window).switches).filter((x) => x.kind === kind);
  return list.length ? Math.max(...list.map((x) => num(x[field]) ?? 0)) : null;
};

const SERIES: SeriesDef[] = [
  {
    name: 'engine.rss',
    unit: 'MB',
    get: (s) => mbOf(obj(s.engine).rss),
    grows: { perHour: 20, total: 30 },
    floor: true,
  },
  {
    name: 'engine.heapUsed',
    unit: 'MB',
    get: (s) => mbOf(obj(s.engine).heapUsed),
    grows: { perHour: 10, total: 20 },
    floor: true,
  },
  {
    name: 'engine.handles',
    unit: '',
    get: (s) => num(obj(s.engine).handles),
    grows: { perHour: 20, total: 30 },
    floor: true,
  },
  { name: 'engine.cpu', unit: '%', get: (s) => num(obj(s.engine).cpu), spikeAt: 50 },
  {
    name: 'engine.loopLag.p99',
    unit: 'ms',
    get: (s) => num(obj(obj(s.engine).loopLag).p99),
    grows: { perHour: 5, total: 10 },
    spikeAt: 50,
  },
  { name: 'memory.free', unit: '%', get: (s) => num(obj(s.memory).free) },
  {
    name: 'strukt.bytes',
    unit: 'MB',
    get: (s) => mbOf(obj(s.governor).struktBytes),
    grows: { perHour: 50, total: 100 },
    floor: true,
  },
  { name: 'spaces.bytes', unit: 'MB', get: (s) => mbOf(obj(s.governor).spaceBytes) },
  {
    name: 'editor.bytes',
    unit: 'MB',
    get: (s) => groupBytes(s, 'editor'),
    grows: { perHour: 50, total: 100 },
    floor: true,
  },
  {
    name: 'window.heap',
    unit: 'MB',
    get: (s) => mbOf(obj(obj(s.window).heap).usedBytes),
    grows: { perHour: 10, total: 20 },
    floor: true,
  },
  {
    name: 'window.domNodes',
    unit: '',
    get: (s) => num(obj(obj(s.window).dom).nodes),
    grows: { perHour: 500, total: 1000 },
    floor: true,
  },
  {
    name: 'window.listeners',
    unit: '',
    get: (s) => num(obj(s.window).listeners),
    grows: { perHour: 100, total: 200 },
    floor: true,
  },
  {
    name: 'app.bytes',
    unit: 'MB',
    get: (s) => {
      const list = arr(obj(s.window).processes);
      return list.length ? list.reduce((n, p) => n + (num(p.bytes) ?? 0), 0) / MB : null;
    },
    grows: { perHour: 50, total: 100 },
    floor: true,
  },
  {
    name: 'window.longTaskMs',
    unit: 'ms',
    get: (s) => num(obj(obj(s.window).longTasks).totalMs),
    spikeAt: 500,
  },
  {
    name: 'window.switch.p50',
    unit: 'ms',
    get: (s) => switchOf(s, 'switch', 'p50'),
    grows: { perHour: 10, total: 20 },
  },
  { name: 'window.switch.max', unit: 'ms', get: (s) => switchOf(s, 'switch', 'max'), spikeAt: 300 },
  {
    name: 'procedures.worstP95',
    unit: 'ms',
    get: (s) => {
      const list = arr(s.procedures);
      return list.length ? Math.max(...list.map((p) => num(p.p95) ?? 0)) : null;
    },
    spikeAt: 500,
  },
];

function mbOf(v: unknown): number | null {
  const n = num(v);
  return n === null ? null : n / MB;
}

/** Budgets: a procedure, a call kind or an housekeeping job over these p95s is slow. */
const BUDGET_MS = {
  procedure: 250,
  window: { switch: 150, wake: 3000, start: 3000, reconnect: 3000 } as Record<string, number>,
  ipc: 300,
  call: { mcp: 5000, api: 5000, model: 30_000, tool: 120_000 } as Record<string, number>,
  housekeeping: 30_000,
};

/** Latency rows from many samples into one per name. */
function mergeLatency(rows: { name: string; row: Row }[], budget: (name: string) => number): Latency[] {
  const by = new Map<string, { count: number; errors: number; p50w: number; p95s: number[]; max: number }>();
  for (const { name, row } of rows) {
    const count = num(row.count) ?? 0;
    const m = by.get(name) ?? { count: 0, errors: 0, p50w: 0, p95s: [], max: 0 };
    m.count += count;
    m.errors += num(row.errors) ?? 0;
    m.p50w += (num(row.p50) ?? 0) * count;
    m.p95s.push(num(row.p95) ?? 0);
    m.max = Math.max(m.max, num(row.max) ?? 0);
    by.set(name, m);
  }
  return [...by.entries()]
    .map(([name, m]) => {
      const p95 = round1(median(m.p95s));
      const worstP95 = round1(Math.max(...m.p95s));
      return {
        name,
        count: m.count,
        errors: m.errors,
        p50: m.count ? round1(m.p50w / m.count) : 0,
        p95,
        worstP95,
        max: round1(m.max),
        slow: p95 > budget(name),
      };
    })
    .sort((a, b) => b.p95 - a.p95 || b.count - a.count);
}

/** Summarizes the records of one window (oldest first, as the store reads them). */
export function summarize(
  records: readonly DiagnosticsRecord[],
  from: number,
  to: number,
): DiagnosticsSummary {
  const samples = records.filter((r) => r.kind === 'sample') as Sample[];
  const logs = records.filter((r) => r.kind === 'log');
  const coveredMs = samples.length > 1 ? samples.at(-1)!.at - samples[0]!.at : 0;
  const intervals = samples.map((s) => num(s.ms) ?? 0).filter((n) => n > 0);

  // Trends and spikes per series.
  const trends: Trend[] = [];
  const spikes: Spike[] = [];
  for (const def of SERIES) {
    const points = samples
      .map((s) => ({ s, y: def.get(s) }))
      .filter((p): p is { s: Sample; y: number } => p.y !== null);
    if (points.length < 2) continue;
    const ys = points.map((p) => p.y);
    const fitted = def.floor ? floorPoints(points) : points.map((p) => ({ x: p.s.at, y: p.y }));
    const perHour = slope(fitted) * 3_600_000;
    const span = points.at(-1)!.s.at - points[0]!.s.at;
    const growth = (fitted.at(-1)?.y ?? 0) - (fitted[0]?.y ?? 0);
    const flagged =
      !!def.grows &&
      points.length >= 10 &&
      span >= 30 * 60_000 &&
      perHour >= def.grows.perHour &&
      growth >= def.grows.total;
    trends.push({
      series: def.name,
      unit: def.unit,
      first: round1(ys[0]!),
      last: round1(ys.at(-1)!),
      min: round1(Math.min(...ys)),
      max: round1(Math.max(...ys)),
      perHour: round1(perHour),
      flagged,
    });
    if (def.spikeAt !== undefined && points.length >= 5) {
      const usual = median(ys);
      const mad = median(ys.map((y) => Math.abs(y - usual)));
      for (const p of points) {
        if (p.y >= def.spikeAt && p.y > usual * 2 && p.y > usual + 6 * Math.max(mad, 1))
          spikes.push({
            series: def.name,
            unit: def.unit,
            at: p.s.at,
            value: round1(p.y),
            usual: round1(usual),
            activity: activityOf(p.s),
          });
      }
    }
  }
  spikes.sort((a, b) => b.value / Math.max(1, b.usual) - a.value / Math.max(1, a.usual));

  // Repeated warnings and errors.
  const byPrint = new Map<string, ErrorLine>();
  for (const l of logs) {
    const fp = String(l.fingerprint);
    const e = byPrint.get(fp);
    const count = num(l.count) ?? 1;
    if (e) {
      e.count += count;
      e.firstAt = Math.min(e.firstAt, num(l.firstAt) ?? l.at);
      e.lastAt = Math.max(e.lastAt, num(l.lastAt) ?? l.at);
      e.example = obj(l.example);
    } else
      byPrint.set(fp, {
        fingerprint: fp,
        level: String(l.level),
        count,
        firstAt: num(l.firstAt) ?? l.at,
        lastAt: num(l.lastAt) ?? l.at,
        example: obj(l.example),
      });
  }
  const errors = [...byPrint.values()].sort((a, b) => b.count - a.count).slice(0, 30);

  const procedures = mergeLatency(
    samples.flatMap((s) => arr(s.procedures).map((row) => ({ name: String(row.path), row }))),
    () => BUDGET_MS.procedure,
  ).slice(0, 25);

  const callKey = (r: Row) => `${String(r.kind)}|${String(r.service)}${r.tool ? `|${String(r.tool)}` : ''}`;
  const calls = mergeLatency(
    samples.flatMap((s) => arr(s.calls).map((row) => ({ name: callKey(row), row }))),
    (name) => BUDGET_MS.call[name.split('|')[0]!] ?? 5000,
  )
    .slice(0, 25)
    .map((l) => {
      const [kind, service, tool] = l.name.split('|') as [string, string, string | undefined];
      return {
        ...l,
        kind,
        service,
        ...(tool ? { tool } : {}),
        errorRate: l.count ? round1((l.errors / l.count) * 100) : 0,
      };
    });

  const turnsBy = new Map<string, TurnRow & { totalMs: number }>();
  for (const s of samples)
    for (const t of arr(s.turns)) {
      const key = String(t.spaceId ?? t.purpose);
      const row = turnsBy.get(key) ?? {
        spaceId: (t.spaceId as string | null) ?? null,
        purpose: String(t.purpose ?? ''),
        count: 0,
        errors: 0,
        interrupted: 0,
        avgMs: 0,
        maxMs: 0,
        totalMs: 0,
        tokens: {},
      };
      row.count += num(t.count) ?? 0;
      row.errors += num(t.errors) ?? 0;
      row.interrupted += num(t.interrupted) ?? 0;
      row.totalMs += num(t.totalMs) ?? 0;
      row.maxMs = Math.max(row.maxMs, num(t.maxMs) ?? 0);
      // Stored as `usage`: a key named for tokens would be redacted on the way in.
      for (const [k, v] of Object.entries(obj(t.usage)))
        if (typeof v === 'number') row.tokens[k] = (row.tokens[k] ?? 0) + v;
      turnsBy.set(key, row);
    }
  const turns = [...turnsBy.values()]
    .map(({ totalMs, ...t }) => ({ ...t, avgMs: t.count ? Math.round(totalMs / t.count) : 0 }))
    .sort((a, b) => b.count - a.count);

  const housekeeping = mergeLatency(
    samples.flatMap((s) => arr(s.housekeeping).map((row) => ({ name: String(row.name), row }))),
    () => BUDGET_MS.housekeeping,
  );

  return {
    from,
    to,
    samples: samples.length,
    coveredMs,
    intervalMs: intervals.length ? Math.round(median(intervals)) : null,
    paused: records
      .filter((r) => r.kind === 'paused')
      .map((r) => ({ at: r.at, reason: String(r.reason ?? '') })),
    sleeps: samples.flatMap((s) =>
      arr(s.sleeps).map((z) => ({ from: num(z.from) ?? 0, to: num(z.to) ?? 0, ms: num(z.ms) ?? 0 })),
    ),
    spannedSleep: samples.reduce((n, s) => {
      const sp = obj(s.spannedSleep);
      return n + (num(sp.procedures) ?? 0) + (num(sp.housekeeping) ?? 0) + (num(sp.calls) ?? 0);
    }, 0),
    recordings: {
      started: records.filter((r) => r.kind === 'started').map((r) => r.at),
      stopped: records
        .filter((r) => r.kind === 'stopped')
        .map((r) => ({ at: r.at, reason: String(r.reason ?? '') })),
    },
    trends,
    spikes: spikes.slice(0, 12),
    errors,
    procedures,
    calls,
    turns,
    housekeeping,
    window: windowSummary(samples),
    governor: governorSummary(samples),
    crashes: crashesOf(samples),
    overhead: overheadOf(samples, coveredMs),
    codeRuns: codeRunsOf(samples),
  };
}

/** The lowest value of each run of 5 samples, at its time. */
function floorPoints(points: { s: Sample; y: number }[]): { x: number; y: number }[] {
  if (points.length < 10) return points.map((p) => ({ x: p.s.at, y: p.y }));
  const out: { x: number; y: number }[] = [];
  for (let i = 0; i < points.length; i += 5) {
    const chunk = points.slice(i, i + 5);
    const low = chunk.reduce((a, b) => (b.y < a.y ? b : a));
    out.push({ x: low.s.at, y: low.y });
  }
  return out;
}

function activityOf(s: Sample): Spike['activity'] {
  const events = Object.fromEntries(
    Object.entries(obj(s.activity))
      .filter((e): e is [string, number] => typeof e[1] === 'number')
      .sort((a, b) => b[1] - a[1])
      .slice(0, 8),
  );
  const procedures = arr(s.procedures)
    .map((p) => ({ path: String(p.path), p95: num(p.p95) ?? 0, count: num(p.count) ?? 0 }))
    .sort((a, b) => b.p95 - a.p95)
    .slice(0, 3);
  return {
    events,
    procedures,
    level: typeof obj(s.governor).level === 'string' ? String(obj(s.governor).level) : null,
    freePct: num(obj(s.memory).free),
  };
}

function windowSummary(samples: Sample[]): WindowSummary | null {
  const withWindow = samples.filter((s) => s.window);
  if (!withWindow.length) return null;
  let reports = 0;
  const longTasks = { count: 0, totalMs: 0, maxMs: 0 };
  const stalls = { count: 0, maxMs: 0 };
  for (const s of withWindow) {
    const w = obj(s.window);
    reports += num(w.reports) ?? 1;
    const lt = obj(w.longTasks);
    longTasks.count += num(lt.count) ?? 0;
    longTasks.totalMs += num(lt.totalMs) ?? 0;
    longTasks.maxMs = Math.max(longTasks.maxMs, num(lt.maxMs) ?? 0);
    const f = obj(w.frames);
    stalls.count += num(f.stalls) ?? 0;
    stalls.maxMs = Math.max(stalls.maxMs, num(f.maxMs) ?? 0);
  }
  const last = obj(withWindow.at(-1)!.window);
  return {
    reports,
    longTasks: { ...longTasks, totalMs: round1(longTasks.totalMs), maxMs: round1(longTasks.maxMs) },
    stalls: { count: stalls.count, maxMs: round1(stalls.maxMs) },
    switches: mergeLatency(
      withWindow.flatMap((s) => arr(obj(s.window).switches).map((row) => ({ name: String(row.kind), row }))),
      (kind) => BUDGET_MS.window[kind] ?? 3000,
    ),
    ipc: mergeLatency(
      withWindow.flatMap((s) => arr(obj(s.window).ipc).map((row) => ({ name: String(row.path), row }))),
      () => BUDGET_MS.ipc,
    ).slice(0, 15),
    latest: {
      domNodes: num(obj(last.dom).nodes),
      heapMb: mbOf(obj(last.heap).usedBytes) === null ? null : round1(mbOf(obj(last.heap).usedBytes)!),
      listeners: num(last.listeners),
    },
  };
}

/** Decisions that act on memory: freezing, interrupting, stopping, making room. */
const ACTS = new Set([
  'governor.froze',
  'governor.interrupted',
  'governor.killed',
  'governor.made_room',
  'governor.hung_stopped',
]);

function governorSummary(samples: Sample[]): GovernorSummary {
  const minutesAt: Record<string, number> = {};
  const decisions: GovernorSummary['decisions'] = [];
  const questionable: GovernorSummary['questionable'] = [];
  let levelChanges = 0;
  let heldWithRoom: { at: number; free: number } | null = null;
  let criticalSince: number | null = null;
  let actedWhileCritical = false;
  for (const s of samples) {
    const g = obj(s.governor);
    const level = typeof g.level === 'string' ? g.level : null;
    const free = num(obj(s.memory).free);
    const t = obj(g.thresholds);
    if (level) minutesAt[level] = round1((minutesAt[level] ?? 0) + (num(s.ms) ?? 0) / 60_000);
    for (const d of arr(s.decisions)) {
      const type = String(d.type);
      const data = obj(d.data);
      const dLevel = typeof data.level === 'string' ? data.level : level;
      const dFree = num(data.free) ?? free;
      if (type === 'governor.level_changed') {
        if (data.from !== data.to) levelChanges++;
        continue;
      }
      decisions.push({
        at: num(d.at) ?? s.at,
        type,
        subjectId: (d.subjectId as string | null) ?? null,
        level: dLevel,
        freePct: dFree,
        data,
      });
      const tight = num(t.tightBelow);
      if (
        ACTS.has(type) &&
        type !== 'governor.hung_stopped' &&
        dLevel === 'ok' &&
        (tight === null || (dFree ?? 0) >= tight)
      )
        questionable.push({
          at: num(d.at) ?? s.at,
          note: `${type.slice(9)} while memory was ok (${dFree ?? '?'}% free)`,
        });
      if (type === 'governor.editors' && data.asleep === true && dLevel === 'ok')
        questionable.push({
          at: num(d.at) ?? s.at,
          note: `editors put to sleep while memory was ok (${dFree ?? '?'}% free)`,
        });
      if (ACTS.has(type)) actedWhileCritical ||= level === 'critical' || level === 'emergency';
    }
    // Queued work held although memory had room and a slot was free.
    const startAt = num(t.startAt);
    if (
      g.heldBy &&
      free !== null &&
      startAt !== null &&
      free >= startAt + 5 &&
      (num(g.slotsUsed) ?? 0) < (num(g.capacity) ?? 0) &&
      !g.queuePaused
    )
      heldWithRoom ??= { at: s.at, free };
    // Critical for a long time with nothing done about it.
    if (level === 'critical' || level === 'emergency') {
      criticalSince ??= s.at;
      if (s.at - criticalSince >= 10 * 60_000 && !actedWhileCritical) {
        questionable.push({
          at: s.at,
          note: `memory ${level} for ${Math.round((s.at - criticalSince) / 60_000)} min with nothing frozen or stopped`,
        });
        actedWhileCritical = true;
      }
    } else {
      criticalSince = null;
      actedWhileCritical = false;
    }
  }
  if (heldWithRoom)
    questionable.push({
      at: heldWithRoom.at,
      note: `queued work held while ${heldWithRoom.free}% was free and a slot was open`,
    });
  const hours = samples.length > 1 ? (samples.at(-1)!.at - samples[0]!.at) / 3_600_000 : 0;
  if (hours > 0 && levelChanges / Math.max(hours, 1) > 6)
    questionable.push({
      at: samples.at(-1)!.at,
      note: `memory level changed ${levelChanges} times in ${round1(hours)} h (flapping)`,
    });
  return {
    minutesAt,
    levelChanges,
    decisions: decisions.slice(-100),
    questionable: questionable.sort((a, b) => a.at - b.at),
  };
}

function crashesOf(samples: Sample[]): DiagnosticsSummary['crashes'] {
  const out = {
    recovered: 0,
    stepFailures: 0,
    stepTimeouts: 0,
    housekeepingFailures: 0,
    editorRestarts: 0,
    warnLines: 0,
    errorLines: 0,
  };
  let lastRestarts: number | null = null;
  for (const s of samples) {
    out.recovered += num(obj(s.activity)['daemon.recovered']) ?? 0;
    out.stepFailures += num(obj(s.steps).failures) ?? 0;
    out.stepTimeouts += num(obj(s.steps).timeouts) ?? 0;
    for (const u of arr(s.housekeeping)) out.housekeepingFailures += num(u.errors) ?? 0;
    out.warnLines += num(obj(s.logs).warn) ?? 0;
    out.errorLines += num(obj(s.logs).error) ?? 0;
    const restarts = num(obj(s.editor).restarts);
    if (restarts !== null) {
      // A lower count means the engine restarted and the count started over.
      if (lastRestarts !== null)
        out.editorRestarts += restarts >= lastRestarts ? restarts - lastRestarts : restarts;
      lastRestarts = restarts;
    }
  }
  return out;
}

function overheadOf(samples: Sample[], coveredMs: number): DiagnosticsSummary['overhead'] {
  const self = samples.map((s) => obj(s.self));
  const ms = self.map((x) => num(x.sampleMs) ?? 0);
  const cpu = self.map((x) => num(x.cpuMs) ?? 0);
  const bytes = self.reduce((n, x) => n + (num(x.lastWriteBytes) ?? 0), 0);
  const totalCpu = cpu.reduce((a, b) => a + b, 0);
  return {
    sampleMs: ms.length ? round1(ms.reduce((a, b) => a + b, 0) / ms.length) : 0,
    sampleMsMax: ms.length ? round1(Math.max(...ms)) : 0,
    cpuMs: cpu.length ? round1(totalCpu / cpu.length) : 0,
    cpuShare: coveredMs > 0 ? Math.round((totalCpu / coveredMs) * 100_000) / 1000 : 0,
    bytesPerHour: coveredMs > 60_000 ? Math.round((bytes / coveredMs) * 3_600_000) : 0,
  };
}

const time = (at: number) => new Date(at).toISOString().replace('T', ' ').slice(0, 19);
const fmt = (n: number, unit: string) => `${n}${unit ? (unit === '%' ? '%' : ` ${unit}`) : ''}`;

/** The summary as Markdown, for a person or a model to read. */
export function summaryMarkdown(s: DiagnosticsSummary): string {
  const lines: string[] = [];
  lines.push(`# Strukt diagnostics, ${time(s.from)} to ${time(s.to)} UTC`, '');
  if (!s.samples) {
    lines.push('No samples in this window. Turn recording on with `strukt diagnostics start`.');
    return lines.join('\n') + '\n';
  }
  lines.push(
    `${s.samples} samples over ${round1(s.coveredMs / 60_000)} min, one every ${round1((s.intervalMs ?? 0) / 1000)} s.` +
      (s.paused.length ? ` Paused ${s.paused.length} times while memory was critical.` : ''),
    '',
  );
  if (s.sleeps.length)
    lines.push(
      `The Mac slept ${s.sleeps.length} ${s.sleeps.length === 1 ? 'time' : 'times'} (${round1(s.sleeps.reduce((n, z) => n + z.ms, 0) / 60_000)} min in all, last at ${time(s.sleeps.at(-1)!.to)} UTC).` +
        (s.spannedSleep ? ` ${s.spannedSleep} timings that spanned a sleep are left out of the stats.` : ''),
      '',
    );

  const flagged = s.trends.filter((t) => t.flagged);
  lines.push('## Trends', '');
  if (flagged.length)
    for (const t of flagged)
      lines.push(
        `- **${t.series}** grows ${fmt(t.perHour, t.unit)}/h: ${fmt(t.first, t.unit)} → ${fmt(t.last, t.unit)} (max ${fmt(t.max, t.unit)}).`,
      );
  else lines.push('- Nothing grows faster than the thresholds.');
  lines.push('', '| Series | First | Last | Max | Per hour |', '| --- | --- | --- | --- | --- |');
  for (const t of s.trends)
    lines.push(
      `| ${t.series} | ${fmt(t.first, t.unit)} | ${fmt(t.last, t.unit)} | ${fmt(t.max, t.unit)} | ${fmt(t.perHour, t.unit)} |`,
    );
  lines.push('');

  lines.push('## Spikes', '');
  if (!s.spikes.length) lines.push('- None.');
  for (const sp of s.spikes) {
    const events = Object.entries(sp.activity.events)
      .map(([k, v]) => `${k} ×${v}`)
      .join(', ');
    const procs = sp.activity.procedures.map((p) => `${p.path} p95 ${p.p95} ms`).join(', ');
    lines.push(
      `- ${time(sp.at)}: **${sp.series}** ${fmt(sp.value, sp.unit)} (usually ${fmt(sp.usual, sp.unit)}). ` +
        `Memory ${sp.activity.level ?? '?'}${sp.activity.freePct !== null ? `, ${sp.activity.freePct}% free` : ''}.` +
        (events ? ` Events: ${events}.` : '') +
        (procs ? ` Slowest: ${procs}.` : ''),
    );
  }
  lines.push('');

  lines.push('## Repeated warnings and errors', '');
  if (!s.errors.length) lines.push('- None.');
  for (const e of s.errors.slice(0, 15)) {
    const ex = e.example as { msg?: string; part?: string; err?: { type?: string; message?: string } };
    lines.push(
      `- ${e.level} ×${e.count} (${time(e.firstAt)} to ${time(e.lastAt)})${ex.part ? ` [${ex.part}]` : ''}: ${ex.msg ?? ''}` +
        (ex.err?.message ? ` (${ex.err.type ?? 'Error'}: ${ex.err.message})` : ''),
    );
  }
  lines.push('');

  const latencyTable = (title: string, rows: Latency[]) => {
    lines.push(`## ${title}`, '');
    if (!rows.length) {
      lines.push('- None.', '');
      return;
    }
    lines.push(
      '| Name | Count | Errors | p50 | p95 | Worst p95 | Max |',
      '| --- | --- | --- | --- | --- | --- | --- |',
    );
    for (const r of rows.slice(0, 15))
      lines.push(
        `| ${r.slow ? `**${r.name}** (slow)` : r.name} | ${r.count} | ${r.errors} | ${r.p50} ms | ${r.p95} ms | ${r.worstP95} ms | ${r.max} ms |`,
      );
    lines.push('');
  };
  latencyTable('Procedures', s.procedures);
  latencyTable('MCP, API and model calls', s.calls);
  latencyTable('Housekeeping jobs', s.housekeeping);

  lines.push('## Agent turns', '');
  if (!s.turns.length) lines.push('- None.');
  for (const t of s.turns.slice(0, 15)) {
    const tokens = Object.entries(t.tokens)
      .map(([k, v]) => `${k} ${v}`)
      .join(', ');
    lines.push(
      `- ${t.spaceId ?? t.purpose}: ${t.count} turns, ${t.errors} failed, ${t.interrupted} interrupted, ${round1(t.avgMs / 1000)} s on average, longest ${round1(t.maxMs / 1000)} s${tokens ? `. Tokens: ${tokens}` : ''}.`,
    );
  }
  lines.push('');

  if (s.window) {
    const w = s.window;
    lines.push(
      '## The window',
      '',
      `- ${w.longTasks.count} long tasks (${w.longTasks.totalMs} ms in all, longest ${w.longTasks.maxMs} ms), ${w.stalls.count} stalled frames (longest ${w.stalls.maxMs} ms).`,
      `- Now: ${w.latest.domNodes ?? '?'} DOM nodes, ${w.latest.heapMb ?? '?'} MB heap, ${w.latest.listeners ?? '?'} listeners added and not removed.`,
      '',
    );
    latencyTable('Switches and editor loads', w.switches);
    latencyTable('Window round trips', w.ipc);
  }

  lines.push('## Governor', '');
  lines.push(
    `- Minutes at each level: ${
      Object.entries(s.governor.minutesAt)
        .map(([k, v]) => `${k} ${v}`)
        .join(', ') || 'none recorded'
    }. Level changes: ${s.governor.levelChanges}.`,
  );
  for (const q of s.governor.questionable) lines.push(`- Looks off at ${time(q.at)}: ${q.note}.`);
  for (const d of s.governor.decisions.slice(-15))
    lines.push(
      `- ${time(d.at)} ${d.type.slice(9)}${d.subjectId ? ` ${d.subjectId}` : ''} at ${d.level ?? '?'}${d.freePct !== null ? `, ${d.freePct}% free` : ''}.`,
    );
  lines.push('');

  lines.push('## Code runs', '');
  if (!s.codeRuns) lines.push('- None.', '');
  else {
    const r = s.codeRuns;
    const list = (o: Record<string, number>) =>
      Object.entries(o)
        .map(([k, v]) => `${k} ${v}`)
        .join(', ');
    lines.push(
      `- ${r.runs} runs (${list(r.outcomes)}), for ${list(r.purposes)}. ${r.failed ? `**${r.failed} the engine failed.**` : 'None the engine failed.'}`,
      `- ${r.calls} tool calls, ${r.failedCalls} failed, ${r.refusedCalls} refused, at most ${r.maxCalls} in one run. At most ${r.maxConcurrent} runs at once.`,
      `- ${r.avgMs} ms on average, longest ${r.maxMs} ms. Sandbox start ${r.avgStartMs} ms on average, slowest ${r.slowStart ? `**${r.maxStartMs} ms**` : `${r.maxStartMs} ms`}. ${Math.round(r.waitMs / 1000)} s waiting on cards. ${r.cut} results cut.`,
      '',
    );
  }

  const c = s.crashes;
  lines.push(
    '## Crashes and failures',
    '',
    `- Unclean engine stops recovered: ${c.recovered}. Engine steps failed: ${c.stepFailures}, timed out: ${c.stepTimeouts}. Housekeeping jobs failed: ${c.housekeepingFailures}. Editor server restarts: ${c.editorRestarts}.`,
    `- Log lines: ${c.warnLines} warnings, ${c.errorLines} errors.`,
    '',
    '## The recorder',
    '',
    `- ${s.overhead.sampleMs} ms and ${s.overhead.cpuMs} ms of CPU per sample (at most ${s.overhead.sampleMsMax} ms), ${s.overhead.cpuShare}% of one core, about ${round1(s.overhead.bytesPerHour / 1024)} KB an hour on disk.`,
    '',
  );
  return lines.join('\n');
}
