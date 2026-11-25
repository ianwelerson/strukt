import type { GovernorStatus, Level, UsageSample } from '@strukt/governor';
import {
  diagnosticsRun,
  redact,
  redactText,
  setLogTap,
  type DiagnosticsStatus,
  type Logger,
  type WindowReport,
} from '@strukt/shared';
import { statSync } from 'node:fs';
import { monitorEventLoopDelay, performance } from 'node:perf_hooks';

type LoopHistogram = ReturnType<typeof monitorEventLoopDelay>;
import { join } from 'node:path';
import { LogDedup } from './logs';
import { round1, Timings, type TimingRow } from './stats';
import { createDiagnosticsStore, type DiagnosticsRecord, type DiagnosticsStore } from './store';

export interface RecorderSettings {
  on: boolean;
  intervalMs: number;
  maxBytes: number;
  keepMs: number;
}

/** A call as the calls table keeps it, the columns the recorder reads. */
export interface CallSlice {
  kind: string;
  service: string;
  name: string;
  spaceId: string | null;
  purpose: string;
  outcome: string;
  startedAt: number;
  endedAt: number | null;
  firstByteMs: number | null;
  usage: Record<string, Record<string, number>>;
}

export interface EventSlice {
  seq: number;
  at: number;
  type: string;
  subjectId: string | null;
  data: Record<string, unknown>;
}

/** What the recorder reads each sample. Every source is optional; a missing one is left out. */
export interface RecorderSources {
  /** The engine process: memory and live handles by kind. */
  engine?(): {
    rss: number;
    heapUsed: number;
    heapTotal: number;
    external: number;
    arrayBuffers: number;
    resources: Record<string, number>;
  };
  governor?(): { status: GovernorStatus; usage: UsageSample | null } | null;
  editor?(): { state: string; restarts: number; generation: number } | null;
  /** Calls that ended in (from, to]. */
  calls?(from: number, to: number): CallSlice[];
  /** Events after `seq`, oldest first. */
  events?(afterSeq: number): EventSlice[];
  lastSeq?(): number;
  /** Engine steps' failure and timeout counts since the engine started. */
  steps?(): Record<string, { failures: number; timeouts: number }>;
  /** Code mode's runs since the last sample (ADR 0061), or null when none ran. */
  codeRuns?(): Record<string, unknown> | null;
}

export interface RecorderDeps {
  /** `<data>/diagnostics`: samples go in `samples/`, the findings file next to them. */
  dir: string;
  settings(): RecorderSettings;
  sources: RecorderSources;
  /** The governor's level: sampling pauses at critical and emergency. */
  level?(): Level | null;
  now?(): number;
  /** Writes the Claude session's folder (the skill and its permissions) when recording starts. */
  prepare?(dir: string): void;
  /** Recording turned on or off (an event for the window and `events watch`). */
  onChange?(on: boolean, reason: string): void;
  log?: Logger;
  /** Watches log lines (tests pass their own; default: every logger's lines). */
  tapLogs?: (tap: ((line: string) => void) | undefined) => void;
  /** Event loop delay (tests pass a fake). */
  loopDelay?: () => Pick<LoopHistogram, 'enable' | 'disable' | 'reset' | 'percentile' | 'max' | 'count'>;
  cpuUsage?: (previous?: NodeJS.CpuUsage) => NodeJS.CpuUsage;
}

/** Memory levels at which sampling waits. */
const PAUSE_AT: ReadonlySet<Level> = new Set(['critical', 'emergency']);
/** Most governor events kept per sample, newest last. */
const MAX_DECISIONS = 50;
/** Event data fields kept with a governor decision (numbers and booleans are always kept). */
const EVENT_TEXT = new Set(['from', 'to', 'level', 'reason', 'kind', 'why', 'mode', 'signal', 'label']);
/** Tool names worth keeping per MCP call: plain identifiers only. */
const TOOL_NAME = /^[\w.:/-]{1,80}$/;

export interface Recorder {
  /** The engine step: follows the setting, takes a sample when one is due. */
  tick(now?: number): void;
  /** A procedure answered after `ms` (the tRPC middleware). Free when off. */
  noteProcedure(path: string, ms: number, ok: boolean): void;
  /** An housekeeping job finished after `ms`. */
  noteHousekeeping(name: string, ms: number, ok: boolean): void;
  /**
   * The Mac slept from `from` to `to`. The next sample marks it, and procedures, jobs and calls
   * that span it are counted apart instead of in the timings (their time is mostly asleep).
   */
  noteSleep(from: number, to: number): void;
  /** The window's numbers for the next sample. */
  report(report: WindowReport): { recording: boolean };
  status(): DiagnosticsStatus;
  read(from: number, to: number, limit?: number): DiagnosticsRecord[];
  readonly store: DiagnosticsStore;
  /** Stops recording without changing the setting (the engine stopping). */
  close(): void;
}

/**
 * The local diagnostics recorder (ADR 0033). Off by default. While on, it samples every
 * `intervalMs` what the engine, the governor, the editor server and the window report, keeps the
 * warning and error log lines deduplicated, and writes everything (through the redactor) as JSON
 * lines under `<data>/diagnostics/samples/`, capped by size and age. Nothing leaves the Mac.
 */
export function createRecorder(deps: RecorderDeps): Recorder {
  const now = deps.now ?? Date.now;
  const store = createDiagnosticsStore(join(deps.dir, 'samples'));
  const cpuUsage = deps.cpuUsage ?? ((p?: NodeJS.CpuUsage) => process.cpuUsage(p));
  const tapLogs = deps.tapLogs ?? setLogTap;
  const procedures = new Timings();
  const housekeeping = new Timings();
  const logs = new LogDedup();
  let windows: { report: WindowReport; count: number } | null = null;
  /** Recent sleeps, newest last: what a timing that spans one is checked against. */
  let sleeps: { from: number; to: number }[] = [];
  /** Sleeps not in a sample yet, and timings left out because they spanned one. */
  let newSleeps: { from: number; to: number }[] = [];
  let spanned = { procedures: 0, housekeeping: 0, calls: 0 };
  const spansSleep = (start: number, end: number) => sleeps.some((z) => start < z.to && end > z.from);

  let on = false;
  let since: number | null = null;
  let lastAt = 0;
  let lastCpu: NodeJS.CpuUsage | null = null;
  let lastSeq = 0;
  let lastSteps: Record<string, { failures: number; timeouts: number }> = {};
  let paused: string | null = null;
  let samples = 0;
  let loop: ReturnType<NonNullable<RecorderDeps['loopDelay']>> | null = null;
  // The recorder's own cost, over this recording.
  let costMs = 0;
  let costCpuMs = 0;
  let written = 0;
  let lastWrite = { ms: 0, bytes: 0 };
  let lastPrune = 0;

  function start(at: number, s: RecorderSettings) {
    on = true;
    since = at;
    lastAt = at;
    samples = 0;
    costMs = 0;
    costCpuMs = 0;
    written = 0;
    paused = null;
    lastCpu = cpuUsage();
    lastSeq = deps.sources.lastSeq?.() ?? 0;
    lastSteps = deps.sources.steps?.() ?? {};
    procedures.drain();
    housekeeping.drain();
    logs.drain(at);
    windows = null;
    try {
      deps.prepare?.(deps.dir);
    } catch (err) {
      deps.log?.warn({ err }, 'could not write the diagnostics session folder');
    }
    loop = (deps.loopDelay ?? (() => monitorEventLoopDelay({ resolution: 20 })))();
    loop.enable();
    tapLogs((line) => logs.feed(line, now()));
    write([{ kind: 'started', at, intervalMs: s.intervalMs }], at);
    deps.onChange?.(true, 'setting');
  }

  function stop(at: number, reason: string) {
    if (!on) return;
    // What came in since the last sample still counts.
    if (!paused) sample(at);
    write([{ kind: 'stopped', at, reason }], at);
    on = false;
    since = null;
    tapLogs(undefined);
    loop?.disable();
    loop = null;
    windows = null;
    procedures.drain();
    housekeeping.drain();
    logs.drain(at);
    deps.onChange?.(false, reason);
  }

  function write(records: DiagnosticsRecord[], at: number) {
    const t0 = performance.now();
    let bytes = 0;
    try {
      // Every stored value goes through the redactor, whatever the source.
      bytes = store.append(
        records.map((r) => redact(r)),
        at,
      );
    } catch (err) {
      deps.log?.warn({ err }, 'could not write diagnostics');
    }
    lastWrite = { ms: round1(performance.now() - t0), bytes };
    written += bytes;
    costMs += lastWrite.ms;
  }

  function prune(at: number, s: RecorderSettings) {
    if (at - lastPrune < 5 * 60_000) return;
    lastPrune = at;
    try {
      store.prune(at, s.maxBytes, s.keepMs);
    } catch (err) {
      deps.log?.warn({ err }, 'could not prune diagnostics');
    }
  }

  function sample(at: number) {
    const t0 = performance.now();
    const c0 = cpuUsage();
    const ms = Math.max(1, at - lastAt);
    const record: DiagnosticsRecord = { kind: 'sample', at, ms };

    const engine = safe(() => deps.sources.engine?.());
    const cpu = lastCpu ? cpuUsage(lastCpu) : null;
    lastCpu = cpuUsage();
    if (engine) {
      const handles = Object.values(engine.resources).reduce((n, v) => n + v, 0);
      record.engine = {
        rss: engine.rss,
        heapUsed: engine.heapUsed,
        heapTotal: engine.heapTotal,
        external: engine.external,
        arrayBuffers: engine.arrayBuffers,
        handles,
        resources: engine.resources,
        cpu: cpu ? round1(((cpu.user + cpu.system) / 1000 / ms) * 100) : 0,
        ...(loop && loop.count > 0
          ? {
              loopLag: {
                p50: round1(loop.percentile(50) / 1e6),
                p99: round1(loop.percentile(99) / 1e6),
                max: round1(loop.max / 1e6),
              },
            }
          : {}),
      };
    }
    loop?.reset();

    const gov = safe(() => deps.sources.governor?.());
    if (gov) {
      const st = gov.status;
      record.memory = {
        total: st.memory.total,
        free: round1(st.memory.free * 100),
        swap: round1(st.memory.swap * 100),
        pressure: st.memory.pressure,
        level: st.memory.level,
      };
      record.governor = {
        level: st.memory.level,
        thresholds: {
          startAt: Math.round(st.memory.thresholds.startAt * 100),
          tightBelow: Math.round(st.memory.thresholds.tightBelow * 100),
          criticalBelow: Math.round(st.memory.thresholds.criticalBelow * 100),
        },
        slotsUsed: st.slots.used,
        capacity: st.slots.capacity,
        queuePaused: st.slots.queuePaused,
        heldBy: st.heldBy ? redactText(st.heldBy).slice(0, 160) : null,
        frozen: st.frozen.length,
        frozenBytes: st.frozen.reduce((n, f) => n + f.bytes, 0),
        editorsAsleep: st.editorsAsleep,
        editorsKeptWarm: st.editorsKeptWarm,
        spaceBytes: st.spaceBytes,
        struktBytes: st.struktBytes,
      };
      if (gov.usage) record.processes = processRows(gov.usage);
    }

    const editor = safe(() => deps.sources.editor?.());
    if (editor)
      record.editor = { state: editor.state, restarts: editor.restarts, generation: editor.generation };

    if (newSleeps.length) {
      record.sleeps = newSleeps.map((z) => ({ from: z.from, to: z.to, ms: z.to - z.from }));
      newSleeps = [];
    }

    const procs = procedures.drain();
    if (procs.length) record.procedures = procs.map(({ key, ...r }) => ({ path: key, ...r }));
    const jobs = housekeeping.drain();
    if (jobs.length) record.housekeeping = jobs.map(({ key, ...r }) => ({ name: key, ...r }));

    const allCalls = safe(() => deps.sources.calls?.(lastAt, at)) ?? [];
    const calls = allCalls.filter((c) => !spansSleep(c.startedAt, c.endedAt ?? c.startedAt));
    spanned.calls += allCalls.length - calls.length;
    if (calls.length) Object.assign(record, callRows(calls));
    if (spanned.procedures || spanned.housekeeping || spanned.calls) {
      record.spannedSleep = spanned;
      spanned = { procedures: 0, housekeeping: 0, calls: 0 };
    }

    const events = safe(() => deps.sources.events?.(lastSeq)) ?? [];
    if (events.length) {
      lastSeq = events.at(-1)!.seq;
      const activity: Record<string, number> = {};
      for (const e of events) activity[e.type] = (activity[e.type] ?? 0) + 1;
      record.activity = activity;
      const decisions = events
        .filter((e) => e.type.startsWith('governor.'))
        .slice(-MAX_DECISIONS)
        .map((e) => ({ at: e.at, type: e.type, subjectId: e.subjectId, data: eventData(e.data) }));
      if (decisions.length) record.decisions = decisions;
    }

    const steps = safe(() => deps.sources.steps?.());
    if (steps) {
      let failures = 0;
      let timeouts = 0;
      for (const [name, s] of Object.entries(steps)) {
        failures += Math.max(0, s.failures - (lastSteps[name]?.failures ?? 0));
        timeouts += Math.max(0, s.timeouts - (lastSteps[name]?.timeouts ?? 0));
      }
      lastSteps = steps;
      if (failures || timeouts) record.steps = { failures, timeouts };
    }

    const codeRuns = safe(() => deps.sources.codeRuns?.());
    if (codeRuns) record.codeRuns = codeRuns;

    if (windows) {
      record.window = { ...windows.report, reports: windows.count };
      windows = null;
    }

    const { rows, dropped } = logs.drain(at);
    let warn = 0;
    let error = 0;
    for (const r of rows) {
      if (r.level === 'warn') warn += r.count;
      else error += r.count;
    }
    if (rows.length || dropped) record.logs = { warn, error, ...(dropped ? { uncounted: dropped } : {}) };

    const cost = cpuUsage(c0);
    const sampleMs = round1(performance.now() - t0);
    const cpuMs = round1((cost.user + cost.system) / 1000);
    record.self = { sampleMs, cpuMs, lastWriteMs: lastWrite.ms, lastWriteBytes: lastWrite.bytes };
    costMs += sampleMs;
    costCpuMs += cpuMs;
    samples++;
    lastAt = at;
    write([record, ...rows], at);
  }

  return {
    store,
    tick(at = now()) {
      const s = deps.settings();
      if (!s.on) {
        if (on) stop(at, 'setting');
        return;
      }
      if (!on) start(at, s);
      if (at - lastAt < s.intervalMs) return;
      const level = safe(() => deps.level?.()) ?? null;
      if (level && PAUSE_AT.has(level)) {
        // Memory is critical: the recorder waits, so it never adds to the pressure.
        if (!paused) {
          paused = `memory ${level}`;
          write([{ kind: 'paused', at, reason: paused }], at);
        }
        return;
      }
      paused = null;
      sample(at);
      prune(at, s);
    },
    noteProcedure(path, ms, ok) {
      if (!on) return;
      const end = now();
      if (spansSleep(end - ms, end)) spanned.procedures++;
      else procedures.note(path, ms, ok);
    },
    noteHousekeeping(name, ms, ok) {
      if (!on) return;
      const end = now();
      if (spansSleep(end - ms, end)) spanned.housekeeping++;
      else housekeeping.note(name, ms, ok);
    },
    noteSleep(from, to) {
      if (to <= from) return;
      sleeps = [...sleeps, { from, to }].slice(-20);
      if (on) newSleeps.push({ from, to });
    },
    report(report) {
      if (!on) return { recording: false };
      windows = windows
        ? { report: mergeReports(windows.report, report), count: windows.count + 1 }
        : { report, count: 1 };
      return { recording: true };
    },
    status() {
      const s = deps.settings();
      const usage = store.usage();
      const run = diagnosticsRun(deps.dir);
      let updatedAt: number | null = null;
      try {
        updatedAt = statSync(run.findings).mtimeMs;
      } catch {
        // No findings yet.
      }
      const span = since === null ? 0 : now() - since;
      return {
        recording: on,
        since,
        intervalMs: s.intervalMs,
        paused,
        folder: deps.dir,
        size: usage,
        samples,
        caps: { maxBytes: s.maxBytes, keepDays: Math.round(s.keepMs / 86_400_000) },
        overhead: {
          sampleMs: samples ? round1(costMs / samples) : 0,
          cpuMs: samples ? round1(costCpuMs / samples) : 0,
          // CPU the recorder used as a share of one core over the recording, in percent.
          cpuShare: span > 0 ? Math.round((costCpuMs / span) * 100 * 1000) / 1000 : 0,
          bytesPerHour: span > 60_000 ? Math.round((written / span) * 3_600_000) : 0,
        },
        findings: { file: run.findings, updatedAt },
        run,
      };
    },
    read: (from, to, limit) => store.read(from, to, limit),
    close() {
      stop(now(), 'engine stopped');
    },
  };
}

function safe<T>(fn: () => T): T | undefined {
  try {
    return fn();
  } catch {
    return undefined;
  }
}

/** Process groups summed by kind and space, heaviest first. */
function processRows(usage: UsageSample) {
  const rows = new Map<
    string,
    {
      kind: string;
      spaceId: string | null;
      label: string;
      top: number;
      groups: number;
      processes: number;
      bytes: number;
      cpu: number;
    }
  >();
  for (const g of usage.groups) {
    const key = `${g.kind}|${g.spaceId ?? ''}`;
    const row = rows.get(key) ?? {
      kind: g.kind,
      spaceId: g.spaceId,
      label: '',
      top: -1,
      groups: 0,
      processes: 0,
      bytes: 0,
      cpu: 0,
    };
    row.groups++;
    row.processes += g.processes.length;
    row.bytes += g.bytes;
    row.cpu = round1(row.cpu + g.cpu);
    if (g.bytes > row.top) {
      row.top = g.bytes;
      // A few words ("vitest run"); commands can carry secrets, so they are redacted and cut.
      row.label = redactText(g.label).slice(0, 60);
    }
    rows.set(key, row);
  }
  return [...rows.values()]
    .sort((a, b) => b.bytes - a.bytes)
    .slice(0, 40)
    .map(({ top: _top, ...r }) => ({ ...r, bytes: Math.round(r.bytes) }));
}

/** Calls by kind and service; turns by space, with tokens. Errors are counted, never kept. */
function callRows(calls: CallSlice[]) {
  const services = new Timings();
  const firstBytes = new Map<string, number[]>();
  const turns = new Map<
    string,
    {
      spaceId: string | null;
      purpose: string;
      count: number;
      errors: number;
      interrupted: number;
      totalMs: number;
      maxMs: number;
      usage: Record<string, number>;
    }
  >();
  for (const c of calls) {
    const ms = Math.max(0, (c.endedAt ?? c.startedAt) - c.startedAt);
    const ok = c.outcome === 'ok';
    if (c.kind === 'turn') {
      const key = c.spaceId ?? c.purpose;
      const t = turns.get(key) ?? {
        spaceId: c.spaceId,
        purpose: c.purpose,
        count: 0,
        errors: 0,
        interrupted: 0,
        totalMs: 0,
        maxMs: 0,
        usage: {},
      };
      t.count++;
      if (c.outcome === 'error') t.errors++;
      if (c.outcome === 'interrupted') t.interrupted++;
      t.totalMs += ms;
      t.maxMs = Math.max(t.maxMs, ms);
      for (const u of Object.values(c.usage ?? {}))
        for (const [k, v] of Object.entries(u)) if (typeof v === 'number') t.usage[k] = (t.usage[k] ?? 0) + v;
      turns.set(key, t);
      continue;
    }
    const tool = c.kind === 'mcp' && TOOL_NAME.test(c.name) ? `|${c.name}` : '';
    const key = `${c.kind}|${c.service}${tool}`;
    services.note(key, ms, ok);
    if (c.firstByteMs !== null) firstBytes.set(key, [...(firstBytes.get(key) ?? []), c.firstByteMs]);
  }
  const out: Record<string, unknown> = {};
  const rows: (TimingRow & { kind: string; service: string; tool?: string; firstByteMs?: number })[] =
    services.drain().map((r) => {
      const [kind, service, tool] = r.key.split('|') as [string, string, string | undefined];
      const fb = firstBytes.get(r.key);
      return {
        ...r,
        kind,
        service,
        ...(tool ? { tool } : {}),
        ...(fb?.length ? { firstByteMs: Math.round(fb.reduce((a, b) => a + b, 0) / fb.length) } : {}),
      };
    });
  if (rows.length) out.calls = rows.map(({ key: _key, ...r }) => r);
  if (turns.size)
    out.turns = [...turns.values()].map((t) => ({
      ...t,
      totalMs: Math.round(t.totalMs),
      maxMs: Math.round(t.maxMs),
    }));
  return out;
}

/** A governor event's data: numbers, booleans and a few short words. Titles and commands stay out. */
function eventData(data: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(data)) {
    if (typeof v === 'number' || typeof v === 'boolean' || v === null) out[k] = v;
    else if (typeof v === 'string' && EVENT_TEXT.has(k)) out[k] = redactText(v).slice(0, 80);
    else if (Array.isArray(v)) out[k] = v.length;
  }
  return out;
}

/** Two reports in one sample (two windows, or a slow sample): counters add, gauges take the last. */
function mergeReports(a: WindowReport, b: WindowReport): WindowReport {
  return {
    longTasks: {
      count: a.longTasks.count + b.longTasks.count,
      totalMs: a.longTasks.totalMs + b.longTasks.totalMs,
      maxMs: Math.max(a.longTasks.maxMs, b.longTasks.maxMs),
    },
    frames: { stalls: a.frames.stalls + b.frames.stalls, maxMs: Math.max(a.frames.maxMs, b.frames.maxMs) },
    dom: b.dom,
    ...((b.heap ?? a.heap) ? { heap: b.heap ?? a.heap } : {}),
    ...((b.listeners ?? a.listeners) !== undefined ? { listeners: b.listeners ?? a.listeners } : {}),
    switches: [...a.switches, ...b.switches],
    ipc: [...a.ipc, ...b.ipc],
    ...((b.processes ?? a.processes) ? { processes: b.processes ?? a.processes } : {}),
  };
}
