/**
 * Leak checks for the soak: a least-squares growth rate per hour for each sampled series, after
 * a warm-up, compared with a threshold. Memory that a garbage collector frees in bursts is fitted
 * on the lowest value of each window, so a sawtooth doesn't read as growth.
 */

export interface Point {
  /** Minutes since the soak started. */
  t: number;
  v: number;
}

export interface LeakRule {
  /** The sample field, like `daemon.heapMb`. */
  metric: string;
  label: string;
  unit: string;
  /** Flagged when the fitted growth per hour is above this... */
  maxPerHour: number;
  /** ...and the fitted growth over the measured part of the run is above this. */
  minGrowth: number;
  /** Fit on each window's lowest value (for memory that is freed in bursts). */
  floor?: boolean;
  /** Samples per window for `floor` (default 5): longer for memory collected less often. */
  window?: number;
  /**
   * A known growth tied to something the soak does (another sample field that counts up, like
   * `activity.wakes`): up to `max` per occurrence is reported as known instead of a leak, with
   * `why`; anything faster is still a leak.
   */
  known?: { per: string; max: number; why: string };
}

export interface LeakFinding {
  metric: string;
  label: string;
  unit: string;
  samples: number;
  first: number;
  last: number;
  perHour: number;
  growth: number;
  maxPerHour: number;
  leak: boolean;
  /** Growth explained by a known cause (see `LeakRule.known`), per occurrence. */
  known?: { per: string; perOccurrence: number; why: string };
}

/** Least-squares slope (per minute) and intercept; slope 0 for fewer than two points. */
export function fit(points: Point[]): { slope: number; intercept: number } {
  const n = points.length;
  if (n < 2) return { slope: 0, intercept: points[0]?.v ?? 0 };
  const mt = points.reduce((s, p) => s + p.t, 0) / n;
  const mv = points.reduce((s, p) => s + p.v, 0) / n;
  let num = 0;
  let den = 0;
  for (const p of points) {
    num += (p.t - mt) * (p.v - mv);
    den += (p.t - mt) ** 2;
  }
  const slope = den === 0 ? 0 : num / den;
  return { slope, intercept: mv - slope * mt };
}

/** The lowest point of each run of `size` points (the last run may be shorter). */
export function floors(points: Point[], size: number): Point[] {
  const out: Point[] = [];
  for (let i = 0; i < points.length; i += size) {
    const chunk = points.slice(i, i + size);
    out.push(chunk.reduce((low, p) => (p.v < low.v ? p : low)));
  }
  return out;
}

/** Reads a dotted path (`daemon.heapMb`) from a sample; NaN when missing. */
export function valueAt(sample: unknown, metric: string): number {
  let value: unknown = sample;
  for (const key of metric.split('.')) value = (value as Record<string, unknown> | undefined)?.[key];
  return typeof value === 'number' ? value : NaN;
}

export function checkLeaks(
  samples: readonly { t: number }[],
  rules: LeakRule[],
  options: { warmupMinutes: number; window?: number } = { warmupMinutes: 5 },
): LeakFinding[] {
  const window = options.window ?? 5;
  return rules.map((rule) => {
    const points = samples
      .filter((s) => s.t >= options.warmupMinutes)
      .map((s) => ({ t: s.t, v: valueAt(s, rule.metric) }))
      .filter((p) => Number.isFinite(p.v));
    const size = rule.window ?? window;
    const fitted = rule.floor && points.length >= size * 2 ? floors(points, size) : points;
    const { slope } = fit(fitted);
    const span = points.length ? points.at(-1)!.t - points[0]!.t : 0;
    const perHour = slope * 60;
    const growth = slope * span;
    // Too few points to say anything: never a finding.
    const over = points.length >= 6 && perHour > rule.maxPerHour && growth > rule.minGrowth;
    let known: LeakFinding['known'];
    if (over && rule.known) {
      // How much the cause grew over the same part of the run (fitted: it may be noisy too).
      const cause = samples
        .filter((s) => s.t >= options.warmupMinutes)
        .map((s) => ({ t: s.t, v: valueAt(s, rule.known!.per) }))
        .filter((p) => Number.isFinite(p.v));
      const occurrences = cause.length >= 2 ? fit(cause).slope * span : NaN;
      const perOccurrence = occurrences > 0 ? growth / occurrences : Infinity;
      if (perOccurrence <= rule.known.max)
        known = { per: rule.known.per, perOccurrence: round(perOccurrence), why: rule.known.why };
    }
    return {
      metric: rule.metric,
      label: rule.label,
      unit: rule.unit,
      samples: points.length,
      first: points[0]?.v ?? NaN,
      last: points.at(-1)?.v ?? NaN,
      perHour: round(perHour),
      growth: round(growth),
      maxPerHour: rule.maxPerHour,
      leak: over && !known,
      ...(known ? { known } : {}),
    };
  });
}

const round = (v: number) => Math.round(v * 100) / 100;

/**
 * What the soak checks. Memory in MB, counts as they are. Thresholds allow for caches that
 * settle after the warm-up; real leaks in an 8-hour run grow far past them.
 */
export const LEAK_RULES: LeakRule[] = [
  {
    metric: 'main.heapMb',
    label: 'App main process heap',
    unit: 'MB',
    maxPerHour: 8,
    minGrowth: 4,
    floor: true,
  },
  {
    metric: 'main.rssMb',
    label: 'App main process memory',
    unit: 'MB',
    maxPerHour: 40,
    minGrowth: 20,
    floor: true,
  },
  { metric: 'main.timers', label: 'App main process timers', unit: '', maxPerHour: 10, minGrowth: 5 },
  { metric: 'main.handles', label: 'App main process handles', unit: '', maxPerHour: 10, minGrowth: 5 },
  { metric: 'main.fds', label: 'App main process open files', unit: '', maxPerHour: 20, minGrowth: 10 },
  { metric: 'shell.heapMb', label: 'Window heap (after GC)', unit: 'MB', maxPerHour: 10, minGrowth: 5 },
  // The window's elements outside the AI conversations (those grow with every turn by design).
  {
    metric: 'shell.otherElements',
    label: 'Window elements outside conversations',
    unit: '',
    maxPerHour: 500,
    minGrowth: 250,
  },
  {
    // A conversation's turns carry listeners and grow with it by design (its chapter bounds it):
    // only the listeners outside the space, Home and review chats count.
    metric: 'shell.otherListeners',
    label: 'Window event listeners outside conversations',
    unit: '',
    maxPerHour: 300,
    minGrowth: 150,
  },
  { metric: 'shell.intervals', label: 'Window intervals', unit: '', maxPerHour: 5, minGrowth: 3 },
  { metric: 'shell.rssMb', label: 'Window memory', unit: 'MB', maxPerHour: 60, minGrowth: 30, floor: true },
  {
    metric: 'anchor.heapMb',
    label: 'Long-lived editor heap (after GC)',
    unit: 'MB',
    maxPerHour: 15,
    minGrowth: 8,
  },
  {
    metric: 'anchor.nodes',
    label: 'Long-lived editor DOM nodes',
    unit: '',
    maxPerHour: 3_000,
    minGrowth: 1_500,
  },
  {
    metric: 'anchor.listeners',
    label: 'Long-lived editor event listeners',
    unit: '',
    maxPerHour: 500,
    minGrowth: 250,
  },
  { metric: 'anchor.intervals', label: 'Long-lived editor intervals', unit: '', maxPerHour: 5, minGrowth: 3 },
  { metric: 'app.renderers', label: 'Renderer processes', unit: '', maxPerHour: 1, minGrowth: 1 },
  {
    metric: 'app.rssMb',
    label: 'App memory, all processes',
    unit: 'MB',
    maxPerHour: 150,
    minGrowth: 75,
    floor: true,
  },
  {
    metric: 'daemon.heapMb',
    label: 'Engine heap',
    unit: 'MB',
    maxPerHour: 8,
    minGrowth: 4,
    floor: true,
    // The engine's heap is collected in full only every 15 to 20 minutes.
    window: 15,
  },
  { metric: 'daemon.rssMb', label: 'Engine memory', unit: 'MB', maxPerHour: 40, minGrowth: 20, floor: true },
  { metric: 'daemon.timers', label: 'Engine timers', unit: '', maxPerHour: 10, minGrowth: 5 },
  { metric: 'daemon.handles', label: 'Engine handles', unit: '', maxPerHour: 10, minGrowth: 5 },
  { metric: 'daemon.fds', label: 'Engine open files', unit: '', maxPerHour: 20, minGrowth: 10 },
  { metric: 'daemon.children', label: 'Engine child processes', unit: '', maxPerHour: 2, minGrowth: 2 },
  {
    metric: 'editor.rssMb',
    label: 'Editor server and extension hosts',
    unit: 'MB',
    maxPerHour: 150,
    minGrowth: 75,
    floor: true,
  },
  { metric: 'editor.processes', label: 'Editor server processes', unit: '', maxPerHour: 2, minGrowth: 2 },
  // The editor server used to keep each sleeping editor's file watches (and its whole session)
  // until it restarted; Strukt patches that in the server (packages/editor/src/serverPatches.ts).
  { metric: 'editor.fds', label: 'Editor server open files', unit: '', maxPerHour: 30, minGrowth: 15 },
  { metric: 'store.dbMb', label: 'Database file and WAL', unit: 'MB', maxPerHour: 50, minGrowth: 25 },
  { metric: 'latency.tabMs', label: 'Tab switch time', unit: 'ms', maxPerHour: 10, minGrowth: 10 },
  { metric: 'latency.spaceMs', label: 'Space switch time', unit: 'ms', maxPerHour: 30, minGrowth: 30 },
];
