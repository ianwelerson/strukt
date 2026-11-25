import { describe, expect, it } from 'vitest';
import {
  admit,
  DEFAULT_SLOTS,
  DEFAULT_THRESHOLDS,
  FreezeController,
  fitsSlots,
  levelOf,
  manualStart,
  slotCapacity,
  validateThresholds,
  type ProcessGroup,
  type Reading,
} from '../src';

const r = (free: number, swap = 0, pressure = 1): Reading => ({ free, swap, pressure });
const MB = 1024 * 1024;

describe('levels', () => {
  it('follows the plan', () => {
    expect(levelOf(r(0.52))).toBe('ok');
    expect(levelOf(r(0.29))).toBe('tight');
    expect(levelOf(r(0.5, 0, 2))).toBe('tight');
    expect(levelOf(r(0.14))).toBe('critical');
    expect(levelOf(r(0.5, 0.2, 4))).toBe('critical');
    expect(levelOf(r(0.07))).toBe('emergency');
    expect(levelOf(r(0.2, 0.9, 4))).toBe('emergency');
  });

  it('rejects thresholds out of order', () => {
    expect(validateThresholds(DEFAULT_THRESHOLDS)).toEqual([]);
    expect(validateThresholds({ ...DEFAULT_THRESHOLDS, tightBelow: 0.1 })).toContain(
      '"Tight below" must be above "Critical below".',
    );
  });
});

describe('slots', () => {
  it('uses the ceiling, the fixed count or one on a slow connection', () => {
    expect(slotCapacity(DEFAULT_SLOTS)).toBe(4);
    expect(slotCapacity({ ...DEFAULT_SLOTS, mode: 'fixed', fixed: 40 })).toBe(16);
    expect(slotCapacity({ ...DEFAULT_SLOTS, lowBandwidth: true })).toBe(1);
  });

  it('counts large items as two, frees slots for waiting work, and caps projects', () => {
    const work = [
      { projectId: 'web', state: 'running' as const, estimate: 5 },
      { projectId: 'api', state: 'waiting' as const },
      { projectId: 'web', state: 'running' as const },
    ];
    expect(fitsSlots(DEFAULT_SLOTS, work, { projectId: 'api' }).fits).toBe(true);
    expect(fitsSlots(DEFAULT_SLOTS, work, { projectId: 'api', estimate: 8 })).toEqual({
      fits: false,
      reason: 'Needs two free slots',
    });
    expect(fitsSlots({ ...DEFAULT_SLOTS, perProject: { web: 2 } }, work, { projectId: 'web' }).fits).toBe(
      false,
    );
  });

  it('never runs more than the app limit, whatever a project cap says', () => {
    for (const slots of [
      { ...DEFAULT_SLOTS, mode: 'fixed' as const, fixed: 2, perProject: { web: 9 } },
      { ...DEFAULT_SLOTS, mode: 'auto' as const, ceiling: 3, perProject: { web: 16 } },
    ]) {
      const work: { projectId: string; state: 'running' }[] = [];
      for (let i = 0; i < 20; i++)
        if (fitsSlots(slots, work, { projectId: 'web' }).fits)
          work.push({ projectId: 'web', state: 'running' });
      expect(work).toHaveLength(slotCapacity(slots));
    }
  });
});

describe('admission', () => {
  const base = {
    now: 100_000,
    setupRunning: false,
    anyFrozen: false,
    reading: r(0.6),
    slots: DEFAULT_SLOTS,
    work: [],
    item: { projectId: 'web' },
  };
  it('admits with room and memory', () => expect(admit(base)).toEqual({ admit: true }));
  it('waits for the cooldown and for a running setup', () => {
    expect(admit({ ...base, lastStartAt: 80_000 })).toMatchObject({
      admit: false,
      reason: 'Waiting for the last start to settle',
    });
    expect(admit({ ...base, setupRunning: true })).toMatchObject({ admit: false });
  });
  it('needs 45% free to start new work, but continuing work only needs OK', () => {
    expect(admit({ ...base, reading: r(0.4) })).toMatchObject({
      admit: false,
      reason: 'Needs 45% free memory',
    });
    expect(admit({ ...base, reading: r(0.4), item: { projectId: 'web', continuing: true } })).toEqual({
      admit: true,
    });
    expect(admit({ ...base, reading: r(0.2) })).toMatchObject({ admit: false, level: 'tight' });
  });
  it('never blocks a space started by hand', () => {
    expect(manualStart(r(0.6))).toEqual({ start: true, makeRoom: [], offerQueueInstead: false });
    const tight = manualStart(r(0.12));
    expect(tight.start).toBe(true);
    expect(tight.offerQueueInstead).toBe(true);
    expect(tight.makeRoom).toContain('sleep-idle-editors');
  });
});

describe('freeze, kill and resume (simulated incident)', () => {
  const groups: ProcessGroup[] = [
    { id: 'vitest-web', bytes: 900 * MB, protected: false },
    { id: 'tsc-api', bytes: 400 * MB, protected: false },
    { id: 'claude-agent', bytes: 1200 * MB, protected: true },
    { id: 'small', bytes: 50 * MB, protected: false },
  ];

  it('matches the expected timeline', () => {
    const g = new FreezeController();
    const timeline: string[] = [];
    const tick = (t: number, reading: Reading) => {
      for (const a of g.step(t * 1000, reading, groups).actions) timeline.push(`${t}s ${a.kind} ${a.group}`);
    };
    tick(0, r(0.5)); // ok
    tick(1, r(0.06)); // emergency: freeze the heaviest unprotected group
    tick(2, r(0.06)); // too soon for another freeze
    tick(4, r(0.06)); // 3 s later: the next heaviest
    tick(7, r(0.06)); // nothing big left (the agent is protected, "small" is under 150 MB)
    tick(21, r(0.06)); // 20 s of emergency: kill the first frozen group
    tick(24, r(0.2)); // tight: nothing changes
    tick(25, r(0.5)); // ok starts counting
    tick(34, r(0.5)); // 9 s of ok: still frozen
    tick(35, r(0.5)); // 10 s of ok: resume what is still frozen
    expect(timeline).toEqual([
      '1s freeze vitest-web',
      '4s freeze tsc-api',
      '21s kill vitest-web',
      '35s resume tsc-api',
    ]);
    expect(g.frozenIds).toEqual([]);
  });

  it('freezes when critical but kills only after 20 s of emergency', () => {
    const g = new FreezeController();
    const at = (t: number, free: number) => g.step(t * 1000, r(free), groups).actions.map((a) => a.kind);
    expect(at(0, 0.12)).toEqual(['freeze']);
    expect(at(30, 0.12)).toEqual(['freeze']);
    expect(at(60, 0.12)).toEqual([]);
    expect(at(61, 0.06)).toEqual([]);
    expect(at(81, 0.06)).toEqual(['kill', 'kill']);
    g.forget('nothing');
    expect(g.frozenIds).toEqual([]);
  });

  it('pauses groups down to the size you set, and none smaller', () => {
    const at = (g: FreezeController) =>
      [0, 3, 6, 9].flatMap((t) => g.step(t * 1000, r(0.05), groups).actions.map((a) => a.group));
    expect(at(new FreezeController(DEFAULT_THRESHOLDS, 40 * MB))).toEqual(['vitest-web', 'tsc-api', 'small']);
    expect(at(new FreezeController(DEFAULT_THRESHOLDS, 500 * MB))).toEqual(['vitest-web']);
  });

  it('never touches protected processes', () => {
    const g = new FreezeController();
    const actions = [0, 3, 6, 9].flatMap((t) => g.step(t * 1000, r(0.05), groups).actions);
    expect(actions.map((a) => a.group)).not.toContain('claude-agent');
  });
});
