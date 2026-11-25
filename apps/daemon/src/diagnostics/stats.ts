/** Small numeric helpers for the diagnostics recorder and its summary. */

/** The value at share `p` (0 to 1) of an ascending list, nearest rank. 0 for an empty list. */
export function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  const i = Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1));
  return sorted[i]!;
}

/** Rounds to one decimal, for milliseconds and percents in the samples. */
export const round1 = (n: number): number => Math.round(n * 10) / 10;

export interface TimingRow {
  key: string;
  count: number;
  errors: number;
  p50: number;
  p95: number;
  max: number;
}

/** Most values kept per key between two samples; past it, a random sample of them stays. */
const RESERVOIR = 256;
/** Most keys kept between two samples. Past it, timings go under `other`. */
const MAX_KEYS = 400;

/**
 * Timings by key between two samples: counts and errors in full, percentiles from at most
 * `RESERVOIR` values per key (reservoir sampling), so memory stays bounded however busy it is.
 */
export class Timings {
  private rows = new Map<string, { count: number; errors: number; max: number; values: number[] }>();

  note(key: string, ms: number, ok = true): void {
    let k = key;
    if (!this.rows.has(k) && this.rows.size >= MAX_KEYS) k = 'other';
    let row = this.rows.get(k);
    if (!row) {
      row = { count: 0, errors: 0, max: 0, values: [] };
      this.rows.set(k, row);
    }
    row.count++;
    if (!ok) row.errors++;
    if (ms > row.max) row.max = ms;
    if (row.values.length < RESERVOIR) row.values.push(ms);
    else {
      const j = Math.floor(Math.random() * row.count);
      if (j < RESERVOIR) row.values[j] = ms;
    }
  }

  get size(): number {
    return this.rows.size;
  }

  /** The rows since the last drain, slowest p95 first, and starts over. */
  drain(): TimingRow[] {
    const out: TimingRow[] = [];
    for (const [key, r] of this.rows) {
      const sorted = [...r.values].sort((a, b) => a - b);
      out.push({
        key,
        count: r.count,
        errors: r.errors,
        p50: round1(percentile(sorted, 0.5)),
        p95: round1(percentile(sorted, 0.95)),
        max: round1(r.max),
      });
    }
    this.rows.clear();
    return out.sort((a, b) => b.p95 - a.p95);
  }
}

/** Least-squares slope of `y` over `x`, or 0 with fewer than two distinct x values. */
export function slope(points: readonly { x: number; y: number }[]): number {
  const n = points.length;
  if (n < 2) return 0;
  let sx = 0;
  let sy = 0;
  for (const p of points) {
    sx += p.x;
    sy += p.y;
  }
  const mx = sx / n;
  const my = sy / n;
  let num = 0;
  let den = 0;
  for (const p of points) {
    num += (p.x - mx) * (p.y - my);
    den += (p.x - mx) ** 2;
  }
  return den === 0 ? 0 : num / den;
}

/** The median of a list (not sorted in place). */
export function median(values: readonly number[]): number {
  return percentile(
    [...values].sort((a, b) => a - b),
    0.5,
  );
}
