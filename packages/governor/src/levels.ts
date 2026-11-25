/** Memory levels, from the plan. All thresholds are shares of total memory and tunable. */
export type Level = 'ok' | 'tight' | 'critical' | 'emergency';

export interface Thresholds {
  /** Queued work may start at or above this much free memory. */
  startAt: number;
  tightBelow: number;
  criticalBelow: number;
  emergencyBelow: number;
  /** Swap share that, with critical pressure, counts as an emergency. */
  emergencySwap: number;
}

export const DEFAULT_THRESHOLDS: Thresholds = {
  startAt: 0.4,
  tightBelow: 0.25,
  criticalBelow: 0.12,
  emergencyBelow: 0.06,
  emergencySwap: 0.8,
};

/** Thresholds must stay in order, or the levels stop making sense. */
export function validateThresholds(t: Thresholds): string[] {
  const errors: string[] = [];
  if (!(t.startAt > t.tightBelow)) errors.push('"Base the next one on" must be above "Tight under".');
  if (!(t.tightBelow > t.criticalBelow)) errors.push('"Tight under" must be above "Critical under".');
  if (!(t.criticalBelow > t.emergencyBelow)) errors.push('"Critical under" must be above "Emergency under".');
  if (!(t.emergencyBelow > 0)) errors.push('"Emergency under" must be above 0%.');
  return errors;
}

export interface Reading {
  /** Free share of memory, 0 to 1. */
  free: number;
  /** Swap used share, 0 to 1. */
  swap: number;
  /** Kernel pressure: 1 normal, 2 warning, 4 critical. */
  pressure: number;
}

export function levelOf(r: Reading, t: Thresholds = DEFAULT_THRESHOLDS): Level {
  const criticalPressure = r.pressure >= 4;
  if (r.free < t.emergencyBelow || (criticalPressure && r.swap >= t.emergencySwap)) return 'emergency';
  if (r.free < t.criticalBelow || criticalPressure) return 'critical';
  if (r.free < t.tightBelow || r.pressure >= 2) return 'tight';
  return 'ok';
}

const SEVERITY: Record<Level, number> = { ok: 0, tight: 1, critical: 2, emergency: 3 };

/** How far back past a line free memory must come before a level is left (ADR 0005). */
export const LEVEL_MARGIN = 0.03;
/**
 * Tight is left only this far past its line: free memory on a busy Mac swings 3 to 4 points
 * around the line every minute or two, and each swing used to wake and sleep the editors (F-001).
 */
export const TIGHT_MARGIN = 0.05;
/**
 * The least time spent in tight before it eases to OK. Getting worse is never held, and critical
 * and emergency (which pause and stop work) end as soon as memory is past the margin.
 */
export const LEVEL_HOLD_MS = 2 * 60_000;

/**
 * The thresholds a level is left by: each line moved up by the margin (tight's by its wider
 * one), the swap line down.
 */
export function leaveThresholds(
  t: Thresholds,
  margin = LEVEL_MARGIN,
  tightMargin = TIGHT_MARGIN,
): Thresholds {
  return {
    ...t,
    tightBelow: t.tightBelow + tightMargin,
    criticalBelow: t.criticalBelow + margin,
    emergencyBelow: t.emergencyBelow + margin,
    emergencySwap: Math.max(0, t.emergencySwap - margin),
  };
}

/**
 * The one memory level everything acts on, with hysteresis. A worse level is entered the moment
 * its line is crossed, so critical and emergency are never delayed. A milder level is entered only
 * once free memory is a clear margin back past the line, and tight is left only after it has
 * lasted at least `holdMs`. Free memory hovering at a line then gives one change, not a flap.
 */
export class LevelTracker {
  private current: Level = 'ok';
  private since = -Infinity;

  constructor(
    private readonly margin = LEVEL_MARGIN,
    private readonly holdMs = LEVEL_HOLD_MS,
    private readonly tightMargin = TIGHT_MARGIN,
  ) {}

  get level(): Level {
    return this.current;
  }

  /** Reads a level from `r` and returns the level to act on. */
  next(r: Reading, t: Thresholds, now: number): Level {
    const raw = levelOf(r, t);
    if (SEVERITY[raw] > SEVERITY[this.current]) return this.enter(raw, now);
    if (SEVERITY[raw] === SEVERITY[this.current]) return this.current;
    if (this.current === 'tight' && now - this.since < this.holdMs) return this.current;
    const back = levelOf(r, leaveThresholds(t, this.margin, this.tightMargin));
    return SEVERITY[back] < SEVERITY[this.current] ? this.enter(back, now) : this.current;
  }

  private enter(level: Level, now: number): Level {
    this.current = level;
    this.since = now;
    return level;
  }
}
