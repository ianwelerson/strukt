/**
 * The governor simulator (D8.6): a simulated Mac, replayed or modelled memory and fake process
 * groups, driven through the daemon's own engine loop and governor steps on fake timers.
 * Nothing here signals a real process.
 */
import {
  createGovernor,
  DEFAULT_SLOTS,
  DEFAULT_THRESHOLDS,
  MB,
  SELF,
  Simulation,
  type GovernorEvent,
  type GovernorSettings,
  type SimJob,
  type SimulationOptions,
} from '@strukt/governor';
import { createLogger } from '@strukt/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createEngine } from './engine/loop';
import { governorSteps } from './governor';

const log = createLogger({ level: 'silent' });
const GB = 1024 * MB;

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-11-05T09:00:00Z') });
});
afterEach(() => {
  vi.useRealTimers();
});

function harness(options: SimulationOptions, settings: Partial<GovernorSettings> = {}) {
  const sim = new Simulation(options);
  const start = Date.now();
  const events: (GovernorEvent & { t: number })[] = [];
  const gov = createGovernor({
    memory: () => sim.memory(),
    processes: sim.procs,
    selfPid: SELF,
    signal: (pid, signal) => sim.procs.signal(pid, signal),
    emit: (e) => events.push({ ...e, t: Math.round((Date.now() - start) / 1000) }),
    settings: () => ({
      thresholds: DEFAULT_THRESHOLDS,
      slots: DEFAULT_SLOTS,
      queuePaused: false,
      keepAwake: false,
      ...settings,
    }),
    spaces: () => sim.spaces,
    turns: () => [],
    interrupt: () => {},
    startQueued: (admit) => sim.startQueued(admit),
  });
  const engine = createEngine({
    log,
    steps: [
      { name: 'simulated Mac', run: ({ now }) => sim.advance(now - start - sim.now) },
      ...governorSteps(gov),
    ],
  });
  return {
    sim,
    gov,
    events,
    async run(seconds: number) {
      engine.start();
      await vi.advanceTimersByTimeAsync(seconds * 1000);
      await engine.stop();
    },
    /** The incident as `<second>s <event> <what>`. */
    timeline() {
      return events.map((e) => {
        const what =
          e.data.label ??
          e.data.to ??
          (e.data.asleep === undefined ? '' : e.data.asleep ? 'asleep' : 'awake');
        return `${e.t}s ${e.type.replace('governor.', '')} ${String(what)}`.trim();
      });
    },
  };
}

const job = (title: string, over: Partial<SimJob> = {}): SimJob => ({
  title,
  projectId: 'web',
  setupMs: 0,
  peakBytes: 1 * GB,
  rampMs: 1000,
  workMs: 10 * 60_000,
  ...over,
});

describe('simulator', () => {
  it('replays a recorded incident and matches the expected timeline', async () => {
    const h = harness({
      totalBytes: 16 * GB,
      otherShare: 0.3,
      replay: [
        { at: 0, free: 0.5 },
        { at: 10_000, free: 0.12 }, // critical
        { at: 40_000, free: 0.06, swap: 0.5, pressure: 4 }, // emergency
        { at: 62_000, free: 0.5 }, // OK again
      ],
    });
    h.sim.enqueue(job('a', { manual: true, peakBytes: 1.5 * GB }));
    h.sim.enqueue(job('b', { manual: true, peakBytes: 1 * GB }));
    // c starts its test run late, so it is frozen late and survives the emergency.
    h.sim.enqueue(job('c', { manual: true, peakBytes: 400 * MB, setupMs: 42_000 }));
    await h.run(80);
    expect(h.timeline()).toEqual([
      '10s level_changed critical',
      '10s froze pnpm test a',
      '10s editors asleep',
      '13s froze pnpm test b',
      '40s level_changed emergency',
      '46s froze pnpm test c',
      '60s killed pnpm test a',
      '60s killed pnpm test b',
      '62s level_changed ok',
      '72s resumed pnpm test c',
      // Editors put to sleep at 10 s stay asleep at least 3 minutes (F-001): not woken yet.
    ]);
    // The agents themselves were never touched; the killed runs' spaces wait for you.
    const agents = h.sim.runs.map((r) => r.agentPid);
    expect(h.sim.procs.signals.filter((s) => agents.includes(s.pid))).toEqual([]);
    expect(h.sim.spaces.map((s) => s.status)).toEqual(['waiting', 'waiting', 'working']);
    expect(h.sim.procs.procs.get(h.sim.runs[2]!.heavyPid!)?.stopped).toBe(false);
  });

  it('finishes 6 queued test-heavy spaces on a 16 GB Mac without freezing it', async () => {
    const h = harness({ totalBytes: 16 * GB, otherShare: 0.35 });
    for (let i = 1; i <= 6; i++)
      h.sim.enqueue(
        job(`suite ${i}`, { setupMs: 5000, peakBytes: 2.5 * GB, rampMs: 20_000, workMs: 60_000 }),
      );
    await h.run(900);
    expect(h.sim.finished).toBe(true);
    expect(h.sim.spaces.map((s) => s.status)).toEqual(Array(6).fill('in_review'));
    expect(h.events.filter((e) => e.type === 'governor.killed')).toEqual([]);
    expect(h.sim.emergencyMs).toBe(0);
    expect(h.sim.lowestFree).toBeGreaterThan(DEFAULT_THRESHOLDS.criticalBelow);
    expect(h.sim.peakRunning).toBeLessThanOrEqual(DEFAULT_SLOTS.ceiling);
    expect(h.events.filter((e) => e.type === 'governor.started')).toHaveLength(6);
  });

  it('rides out another app eating memory: freezes the test runs, never kills, resumes', async () => {
    const h = harness({
      totalBytes: 16 * GB,
      otherShare: 0.35,
      // Another app takes a fifth of the Mac for two minutes.
      otherSpike: (at) => (at >= 100_000 && at < 220_000 ? 0.2 : 0),
    });
    for (let i = 1; i <= 6; i++)
      h.sim.enqueue(
        job(`suite ${i}`, { setupMs: 5000, peakBytes: 2.5 * GB, rampMs: 20_000, workMs: 60_000 }),
      );
    await h.run(1200);
    const kinds = h.events.map((e) => e.type);
    expect(kinds).toContain('governor.froze');
    expect(kinds).toContain('governor.resumed');
    expect(kinds).not.toContain('governor.killed');
    expect(h.sim.emergencyMs).toBe(0);
    expect(h.sim.finished).toBe(true);
    expect(h.sim.spaces.map((s) => s.status)).toEqual(Array(6).fill('in_review'));
    // Nothing new started while the spike lasted.
    const startedDuringSpike = h.events.filter(
      (e) => e.type === 'governor.started' && e.t >= 100 && e.t < 220,
    );
    expect(startedDuringSpike).toEqual([]);
  });

  it('with pacing off rides the same spike doing nothing but recording, and runs 5 of 6 at once', async () => {
    const h = harness(
      {
        totalBytes: 16 * GB,
        otherShare: 0.35,
        otherSpike: (at) => (at >= 100_000 && at < 220_000 ? 0.2 : 0),
      },
      { pacing: false, slots: { ...DEFAULT_SLOTS, mode: 'fixed', fixed: 5 } },
    );
    for (let i = 1; i <= 6; i++)
      h.sim.enqueue(job(`suite ${i}`, { setupMs: 5000, peakBytes: 1 * GB, rampMs: 20_000, workMs: 120_000 }));
    await h.run(30);
    // Slots only: five start at once, no cooldown, the sixth waits for a slot.
    expect(h.events.filter((e) => e.type === 'governor.started')).toHaveLength(5);
    expect(h.gov.status(Date.now()).heldBy).toBe('All slots are in use');
    await h.run(1200);
    const kinds = h.events.map((e) => e.type);
    // Watched and recorded: the level went critical. Acted on: nothing.
    expect(h.events.some((e) => e.type === 'governor.level_changed' && e.data.to !== 'ok')).toBe(true);
    for (const kind of ['governor.froze', 'governor.killed', 'governor.interrupted', 'governor.editors'])
      expect(kinds).not.toContain(kind);
    expect(h.sim.procs.signals).toEqual([]);
    expect(h.sim.peakRunning).toBe(5);
    expect(h.sim.finished).toBe(true);
  });

  /** Free memory wobbling around the tight line (30%), a reading every 5 s, like the 8-hour soak. */
  const hover = (from: number, to: number, center = 0.3) => {
    const wobble = [-0.006, 0.004, 0.009, -0.002, 0.012, -0.009, 0.003, 0.007];
    const points = [];
    for (let at = from, i = 0; at < to; at += 5000, i++)
      points.push({ at, free: center + wobble[i % wobble.length]! });
    return points;
  };

  it('holds one level while free memory hovers at the tight line, and the reasons match it', async () => {
    const h = harness({
      totalBytes: 16 * GB,
      otherShare: 0.3,
      replay: [
        ...hover(0, 30 * 60_000),
        // A clear rise past the margin (33%), then back to hovering.
        { at: 30 * 60_000, free: 0.36 },
        ...hover(32 * 60_000, 60 * 60_000),
      ],
    });
    h.sim.enqueue(job('queued'));
    await h.run(60 * 60);
    const changes = h.events.filter((e) => e.type === 'governor.level_changed').map((e) => e.data.to);
    // One change per margin crossing: into tight, out past 33%, back below 30%.
    expect(changes).toEqual(['tight', 'ok', 'tight']);
    // Editors follow that level, and their reason says it.
    const editors = h.events.filter((e) => e.type === 'governor.editors');
    expect(editors.map((e) => [e.data.asleep, e.data.level])).toEqual([
      [true, 'tight'],
      [false, 'ok'],
      [true, 'tight'],
    ]);
    for (const e of editors)
      expect(e.data.reason).toBe(
        e.data.level === 'ok' ? 'Memory is OK' : `Memory is ${String(e.data.level)}`,
      );
    // Admission reads the same level: held as tight, never started below the start line.
    expect(h.gov.status(Date.now()).memory.level).toBe('tight');
    expect(h.gov.status(Date.now()).heldBy).toBe('Memory is tight');
    expect(h.events.filter((e) => e.type === 'governor.started')).toEqual([]);
  });

  it('still reacts at once to a real drop: critical and emergency are never held back', async () => {
    const h = harness({
      totalBytes: 16 * GB,
      otherShare: 0.3,
      replay: [
        ...hover(0, 20_000),
        { at: 20_000, free: 0.12 },
        { at: 25_000, free: 0.05, swap: 0.5, pressure: 4 },
        { at: 30_000, free: 0.5 },
      ],
    });
    await h.run(40);
    expect(h.timeline().filter((l) => l.includes('level_changed'))).toEqual([
      '1s level_changed tight',
      '20s level_changed critical',
      '25s level_changed emergency',
      // Left as soon as memory is back: a stale emergency never stops work.
      '30s level_changed ok',
    ]);
  });

  it('with pacing off records the same single level change and acts on nothing', async () => {
    const h = harness(
      { totalBytes: 16 * GB, otherShare: 0.3, replay: hover(0, 30 * 60_000) },
      { pacing: false },
    );
    await h.run(30 * 60);
    expect(h.events.filter((e) => e.type === 'governor.level_changed').map((e) => e.data.to)).toEqual([
      'tight',
    ]);
    expect(h.events.filter((e) => e.type === 'governor.editors')).toEqual([]);
    expect(h.gov.controlLevel()).toBe('ok');
    expect(h.gov.level()).toBe('tight');
  });
});
