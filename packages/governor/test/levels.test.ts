import { describe, expect, it } from 'vitest';
import { DEFAULT_THRESHOLDS, LEVEL_HOLD_MS, LevelTracker, leaveThresholds } from '../src';

const at = (free: number, pressure = 1, swap = 0) => ({ free, swap, pressure });

describe('the memory level with hysteresis', () => {
  it('keeps the owner thresholds and leaves tight 5 points past its line, the others 3', () => {
    expect(DEFAULT_THRESHOLDS).toMatchObject({
      startAt: 0.4,
      tightBelow: 0.25,
      criticalBelow: 0.12,
      emergencyBelow: 0.06,
    });
    const leave = leaveThresholds(DEFAULT_THRESHOLDS);
    expect(leave.tightBelow).toBeCloseTo(0.3);
    expect(leave.criticalBelow).toBeCloseTo(0.15);
    expect(leave.emergencyBelow).toBeCloseTo(0.09);
    expect(leave.startAt).toBe(0.4);
  });

  it('enters tight at the line and leaves only past the margin, after the hold', () => {
    const l = new LevelTracker();
    const t = DEFAULT_THRESHOLDS;
    expect(l.next(at(0.249), t, 0)).toBe('tight');
    // Back above the line but inside the margin: still tight.
    expect(l.next(at(0.27), t, LEVEL_HOLD_MS * 2)).toBe('tight');
    // Past the margin, but tight has not lasted its hold yet.
    const l2 = new LevelTracker();
    l2.next(at(0.24), t, 0);
    expect(l2.next(at(0.35), t, LEVEL_HOLD_MS - 1)).toBe('tight');
    expect(l2.next(at(0.35), t, LEVEL_HOLD_MS)).toBe('ok');
  });

  it('gets worse at once, and leaves critical as soon as memory is past the margin', () => {
    const l = new LevelTracker();
    const t = DEFAULT_THRESHOLDS;
    expect(l.next(at(0.24), t, 0)).toBe('tight');
    expect(l.next(at(0.1), t, 1)).toBe('critical');
    expect(l.next(at(0.04), t, 2)).toBe('emergency');
    expect(l.next(at(0.08), t, 3)).toBe('emergency');
    expect(l.next(at(0.1), t, 4)).toBe('critical');
    expect(l.next(at(0.14), t, 5)).toBe('critical');
    expect(l.next(at(0.18), t, 6)).toBe('tight');
  });

  it('treats kernel pressure the same way: tight at once, OK after the hold', () => {
    const l = new LevelTracker();
    const t = DEFAULT_THRESHOLDS;
    expect(l.next(at(0.41, 2), t, 0)).toBe('tight');
    expect(l.next(at(0.41, 1), t, 1000)).toBe('tight');
    expect(l.next(at(0.41, 1), t, LEVEL_HOLD_MS)).toBe('ok');
  });
});
