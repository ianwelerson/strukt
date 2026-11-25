import { describe, expect, it } from 'vitest';
import { checkLeaks, fit, floors, valueAt, type LeakRule } from './leaks';

const rule: LeakRule = { metric: 'daemon.heapMb', label: 'Heap', unit: 'MB', maxPerHour: 8, minGrowth: 4 };
const minutes = (n: number, v: (t: number) => number) =>
  Array.from({ length: n }, (_, t) => ({ t, daemon: { heapMb: v(t) } }));

describe('leak checks', () => {
  it('fits a straight line', () => {
    const { slope, intercept } = fit([
      { t: 0, v: 10 },
      { t: 1, v: 12 },
      { t: 2, v: 14 },
    ]);
    expect(slope).toBeCloseTo(2);
    expect(intercept).toBeCloseTo(10);
    expect(fit([{ t: 0, v: 3 }])).toEqual({ slope: 0, intercept: 3 });
  });

  it('keeps the lowest point of each window', () => {
    const points = [5, 3, 4, 9, 1, 2, 7].map((v, t) => ({ t, v }));
    expect(floors(points, 3).map((p) => p.v)).toEqual([3, 1, 7]);
  });

  it('reads dotted paths and says NaN when a value is missing', () => {
    expect(valueAt({ a: { b: 2 } }, 'a.b')).toBe(2);
    expect(valueAt({ a: {} }, 'a.b')).toBeNaN();
  });

  it('flags steady growth over the threshold and not a flat series', () => {
    const [leaking] = checkLeaks(
      minutes(60, (t) => 100 + t * 0.5),
      [rule],
      { warmupMinutes: 5 },
    );
    expect(leaking).toMatchObject({ leak: true, perHour: 30, samples: 55 });
    const [flat] = checkLeaks(
      minutes(60, (t) => 100 + (t % 2)),
      [rule],
      { warmupMinutes: 5 },
    );
    expect(flat!.leak).toBe(false);
  });

  it('ignores the warm-up, where caches fill', () => {
    const [settled] = checkLeaks(
      minutes(60, (t) => (t < 10 ? 50 + t * 5 : 100)),
      [rule],
      { warmupMinutes: 10 },
    );
    expect(settled!.leak).toBe(false);
  });

  it("doesn't read a garbage collector's sawtooth as growth when fitting on floors", () => {
    // Climbs for 4 minutes, then drops back: the peaks line up late in the run by chance.
    const saw = minutes(60, (t) => 100 + (t % 5) * 10 + (t > 50 ? 5 : 0));
    const [raw] = checkLeaks(saw, [rule], { warmupMinutes: 0 });
    const [floored] = checkLeaks(saw, [{ ...rule, floor: true }], { warmupMinutes: 0 });
    expect(floored!.perHour).toBeLessThan(raw!.perHour + 1);
    expect(floored!.leak).toBe(false);
  });

  it('needs a few points and a real amount of growth before it says leak', () => {
    const [short] = checkLeaks(
      minutes(8, (t) => t * 100),
      [rule],
      { warmupMinutes: 5 },
    );
    expect(short!.leak).toBe(false);
    const [tiny] = checkLeaks(
      minutes(25, (t) => 100 + t * 0.15),
      [rule],
      { warmupMinutes: 0 },
    );
    // 9 MB an hour, but under 4 MB over the run.
    expect(tiny!.perHour).toBeGreaterThan(8);
    expect(tiny!.leak).toBe(false);
  });

  it('reports growth that a known cause explains, and still flags anything faster', () => {
    const known: LeakRule = {
      ...rule,
      metric: 'editor.fds',
      known: { per: 'activity.loads', max: 1.5, why: 'one per load' },
    };
    const run = (perLoad: number) =>
      Array.from({ length: 60 }, (_, t) => ({
        t,
        editor: { fds: 50 + t * 5 * perLoad },
        activity: { loads: t * 5 },
      }));
    const [explained] = checkLeaks(run(1), [known], { warmupMinutes: 5 });
    expect(explained).toMatchObject({ leak: false, known: { perOccurrence: 1, why: 'one per load' } });
    const [faster] = checkLeaks(run(3), [known], { warmupMinutes: 5 });
    expect(faster!.leak).toBe(true);
    expect(faster!.known).toBeUndefined();
  });
});
