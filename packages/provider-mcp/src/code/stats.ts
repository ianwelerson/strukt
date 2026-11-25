import type { CodeRunOutcome, CodeRunResult } from './run';

/**
 * Code runs since the last diagnostics sample (ADR 0061): counts by outcome, calls, time and
 * the slowest sandbox start. Memory only; the recorder drains it each sample.
 */
export interface CodeRunSample {
  runs: number;
  outcomes: Partial<Record<CodeRunOutcome, number>>;
  /** Runs by who they worked for (`space`, `home`, `setup:chat`…). */
  purposes: Record<string, number>;
  calls: number;
  failedCalls: number;
  refusedCalls: number;
  /** Most calls one run made. */
  maxCalls: number;
  totalMs: number;
  maxMs: number;
  /** Spawning the sandbox to its first message: the slowest, and the sum (for an average). */
  maxStartMs: number;
  totalStartMs: number;
  /** Time runs spent waiting for your answer on cards. */
  waitMs: number;
  /** Results longer than the limit, cut. */
  cut: number;
  /** Most runs going on at once. */
  maxConcurrent: number;
}

export interface CodeRunStats {
  /** A run started; `note` ends it. */
  begin(): void;
  note(result: CodeRunResult, purpose: string): void;
  /** What ran since the last drain, or null when nothing did. */
  drain(): CodeRunSample | null;
  /** Runs going on now. */
  running(): number;
  /** Counts since the engine started, for status. */
  total(): { runs: number; failed: number };
}

const empty = (): CodeRunSample => ({
  runs: 0,
  outcomes: {},
  purposes: {},
  calls: 0,
  failedCalls: 0,
  refusedCalls: 0,
  maxCalls: 0,
  totalMs: 0,
  maxMs: 0,
  maxStartMs: 0,
  totalStartMs: 0,
  waitMs: 0,
  cut: 0,
  maxConcurrent: 0,
});

export function createCodeRunStats(): CodeRunStats {
  let sample = empty();
  let runs = 0;
  let failed = 0;
  let active = 0;
  return {
    begin() {
      active++;
      sample.maxConcurrent = Math.max(sample.maxConcurrent, active);
    },
    note(r, purpose) {
      active = Math.max(0, active - 1);
      runs++;
      if (r.outcome !== 'ok') failed++;
      const s = sample;
      s.runs++;
      s.outcomes[r.outcome] = (s.outcomes[r.outcome] ?? 0) + 1;
      s.purposes[purpose] = (s.purposes[purpose] ?? 0) + 1;
      s.calls += r.calls.length;
      s.failedCalls += r.calls.filter((c) => !c.ok && !c.refused).length;
      s.refusedCalls += r.calls.filter((c) => c.refused).length;
      s.maxCalls = Math.max(s.maxCalls, r.calls.length);
      s.totalMs += Math.round(r.ms);
      s.maxMs = Math.max(s.maxMs, Math.round(r.ms));
      s.maxStartMs = Math.max(s.maxStartMs, Math.round(r.startMs));
      s.totalStartMs += Math.round(r.startMs);
      s.waitMs += Math.round(r.waitMs);
      if (r.cut) s.cut++;
    },
    drain() {
      if (!sample.runs) return null;
      const out = sample;
      sample = empty();
      sample.maxConcurrent = active;
      return out;
    },
    running: () => active,
    total: () => ({ runs, failed }),
  };
}
