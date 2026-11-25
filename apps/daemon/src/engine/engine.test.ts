import { createLogger } from '@strukt/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createEngine, type EngineStep } from './loop';
import { createHousekeeping } from './housekeeping';

const log = createLogger({ level: 'silent' });

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-11-05T09:00:00Z') });
});
afterEach(() => {
  vi.useRealTimers();
});

function recorder() {
  const calls: string[] = [];
  const step = (name: string, run?: () => unknown, everyMs?: number): EngineStep => ({
    name,
    everyMs,
    run: () => {
      calls.push(name);
      return run?.() as void;
    },
  });
  return { calls, step };
}

describe('engine loop', () => {
  it('ticks every second and runs steps in order', async () => {
    const { calls, step } = recorder();
    const engine = createEngine({ steps: [step('a'), step('b')], log });
    engine.start();
    await vi.advanceTimersByTimeAsync(999);
    expect(calls).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(calls).toEqual(['a', 'b']);
    await vi.advanceTimersByTimeAsync(3000);
    expect(engine.stats().ticks).toBe(4);
    expect(calls.slice(-2)).toEqual(['a', 'b']);
    await engine.stop();
    await vi.advanceTimersByTimeAsync(5000);
    expect(engine.stats().ticks).toBe(4);
  });

  it('keeps going when a step throws or rejects', async () => {
    const { calls, step } = recorder();
    const engine = createEngine({
      steps: [
        step('throws', () => {
          throw new Error('boom');
        }),
        step('rejects', () => Promise.reject(new Error('nope'))),
        step('fine'),
      ],
      log,
    });
    engine.start();
    await vi.advanceTimersByTimeAsync(3000);
    expect(calls.filter((c) => c === 'fine')).toHaveLength(3);
    const stats = engine.stats().steps;
    expect(stats.throws).toMatchObject({ runs: 3, failures: 3, lastError: 'boom' });
    expect(stats.rejects).toMatchObject({ failures: 3, lastError: 'nope' });
    expect(stats.fine).toMatchObject({ runs: 3, failures: 0 });
    await engine.stop();
  });

  it('moves past a hung step and skips it until it finishes', async () => {
    const { calls, step } = recorder();
    let finish!: () => void;
    const engine = createEngine({
      steps: [step('hangs', () => new Promise<void>((r) => (finish = r))), step('after')],
      log,
      stepTimeoutMs: 500,
    });
    engine.start();
    await vi.advanceTimersByTimeAsync(1000 + 500);
    expect(calls).toEqual(['hangs', 'after']);
    expect(engine.stats().steps.hangs).toMatchObject({ running: true, timeouts: 1 });
    await vi.advanceTimersByTimeAsync(2000);
    expect(calls.filter((c) => c === 'hangs')).toHaveLength(1);
    expect(calls.filter((c) => c === 'after').length).toBeGreaterThanOrEqual(3);
    finish();
    await vi.advanceTimersByTimeAsync(1000);
    expect(calls.filter((c) => c === 'hangs')).toHaveLength(2);
    await engine.stop();
  });

  it('honours a step interval', async () => {
    const { calls, step } = recorder();
    const engine = createEngine({ steps: [step('every 30 s', undefined, 30_000)], log });
    engine.start();
    await vi.advanceTimersByTimeAsync(65_000);
    expect(calls).toHaveLength(3);
    await engine.stop();
  });

  it('runs a tick right away when nudged', async () => {
    const { calls, step } = recorder();
    const engine = createEngine({ steps: [step('a')], log });
    engine.start();
    engine.nudge();
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toEqual(['a']);
    await engine.stop();
  });

  it('never overlaps ticks when a tick runs long', async () => {
    let active = 0;
    let maxActive = 0;
    const engine = createEngine({
      steps: [
        {
          name: 'slow',
          run: async () => {
            active++;
            maxActive = Math.max(maxActive, active);
            await new Promise((r) => setTimeout(r, 2500));
            active--;
          },
        },
      ],
      log,
    });
    engine.start();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(maxActive).toBe(1);
    expect(engine.stats().ticks).toBe(4);
    const stopping = engine.stop();
    await vi.advanceTimersByTimeAsync(3000);
    await stopping;
  });
});

describe('housekeeping scheduler', () => {
  const MIN = 60_000;

  function setup() {
    const runs: Record<string, number> = { prs: 0, messages: 0, broken: 0 };
    const housekeeping = createHousekeeping({
      log,
      jobs: [
        { name: 'prs', intervalMs: 90_000, run: () => void runs.prs!++ },
        { name: 'messages', intervalMs: 5000, slowWhenAway: false, run: () => void runs.messages!++ },
        {
          name: 'broken',
          intervalMs: 60_000,
          run: () => {
            runs.broken!++;
            throw new Error('offline');
          },
        },
      ],
    });
    const engine = createEngine({
      steps: [{ name: 'housekeeping', run: ({ now }) => housekeeping.tick(now) }],
      log,
    });
    return { runs, housekeeping, engine };
  }

  it('runs each job on its interval', async () => {
    const { runs, engine } = setup();
    engine.start();
    await vi.advanceTimersByTimeAsync(3 * MIN);
    // Due on the first tick, then every 90 s / 5 s / 60 s.
    expect(runs.prs).toBe(2);
    expect(runs.messages).toBe(36);
    expect(runs.broken).toBe(3);
    await engine.stop();
  });

  it('slows ×4 after 20 minutes away, except jobs that never slow', async () => {
    const { runs, housekeeping, engine } = setup();
    engine.start();
    await vi.advanceTimersByTimeAsync(20 * MIN);
    expect(housekeeping.isAway(Date.now())).toBe(true);
    const before = { ...runs };
    await vi.advanceTimersByTimeAsync(18 * MIN);
    // 18 min at 90 s × 4 = 6 min: three runs instead of twelve.
    expect(runs.prs! - before.prs!).toBe(3);
    expect(runs.messages! - before.messages!).toBe((18 * MIN) / 5000);
    expect(housekeeping.status(Date.now()).find((j) => j.name === 'prs')?.effectiveMs).toBe(6 * MIN);

    housekeeping.markActive(Date.now());
    expect(housekeeping.isAway(Date.now())).toBe(false);
    const back = runs.prs!;
    await vi.advanceTimersByTimeAsync(9 * MIN);
    expect(runs.prs! - back).toBeGreaterThanOrEqual(5);
    await engine.stop();
  });

  it('runs a refresh right away, even while away', async () => {
    const { runs, housekeeping, engine } = setup();
    engine.start();
    await vi.advanceTimersByTimeAsync(20 * MIN);
    const before = runs.prs!;
    await housekeeping.refresh('prs');
    expect(runs.prs).toBe(before + 1);
    await expect(housekeeping.refresh('nope')).rejects.toThrow(/No housekeeping job/);
    await engine.stop();
  });

  it('isolates failing jobs', async () => {
    const { runs, housekeeping, engine } = setup();
    engine.start();
    await vi.advanceTimersByTimeAsync(2 * MIN);
    const broken = housekeeping.status(Date.now()).find((j) => j.name === 'broken');
    expect(broken).toMatchObject({ failures: runs.broken, lastError: 'offline' });
    expect(runs.prs).toBeGreaterThan(0);
    await engine.stop();
  });
});

describe('housekeeping in Travel mode', () => {
  const MIN = 60_000;

  function setup() {
    const net = { offline: false, lowBandwidth: false };
    const runs: Record<string, number> = { prs: 0, trackers: 0, disk: 0 };
    const housekeeping = createHousekeeping({
      log,
      network: () => net,
      // You stay at the Mac, so nothing slows for being away.
      awayAfterMs: 24 * 60 * MIN,
      jobs: [
        {
          name: 'prs',
          intervalMs: 2 * MIN,
          network: true,
          lowBandwidth: 15 * MIN,
          run: () => void runs.prs!++,
        },
        {
          name: 'trackers',
          intervalMs: 5 * MIN,
          network: true,
          lowBandwidth: 'off',
          run: () => void runs.trackers!++,
        },
        { name: 'disk', intervalMs: 30 * MIN, run: () => void runs.disk!++ },
      ],
    });
    const engine = createEngine({
      steps: [{ name: 'housekeeping', run: ({ now }) => housekeeping.tick(now) }],
      log,
    });
    return { net, runs, housekeeping, engine };
  }

  it('runs nothing that needs the network while offline, and catches up on return', async () => {
    const { net, runs, housekeeping, engine } = setup();
    net.offline = true;
    engine.start();
    await vi.advanceTimersByTimeAsync(20 * MIN);
    expect(runs).toEqual({ prs: 0, trackers: 0, disk: 1 });
    expect(housekeeping.status(Date.now()).find((j) => j.name === 'prs')).toMatchObject({
      paused: 'offline',
      lastOkAt: null,
    });
    await expect(housekeeping.refresh('prs')).rejects.toThrow(/You're offline/);
    // Refresh everything offline: only what stays on this Mac.
    await housekeeping.refresh();
    expect(runs).toEqual({ prs: 0, trackers: 0, disk: 2 });

    net.offline = false;
    await housekeeping.catchUp();
    expect(runs).toMatchObject({ prs: 1, trackers: 1 });
    const prs = housekeeping.status(Date.now()).find((j) => j.name === 'prs')!;
    expect(prs).toMatchObject({ paused: null, lastOkAt: Date.now() });
    await engine.stop();
  });

  it('reads PRs every 15 minutes and pauses trackers in low-bandwidth mode', async () => {
    const { net, runs, housekeeping, engine } = setup();
    net.lowBandwidth = true;
    engine.start();
    await vi.advanceTimersByTimeAsync(31 * MIN);
    // Due on the first tick, then every 15 minutes.
    expect(runs.prs).toBe(3);
    expect(runs.trackers).toBe(0);
    expect(housekeeping.status(Date.now()).find((j) => j.name === 'trackers')?.paused).toBe('low_bandwidth');
    // Your Refresh still runs it.
    await housekeeping.refresh('trackers');
    expect(runs.trackers).toBe(1);
    // Out of the mode: the catch-up runs what the mode slowed or paused.
    net.lowBandwidth = false;
    await housekeeping.catchUp();
    expect(runs.trackers).toBe(2);
    await engine.stop();
  });
});
