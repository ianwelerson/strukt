/**
 * Pace work by memory (ADR 0038): with pacing off the governor still samples and records, makes
 * no control decisions, and only work slots set the pace. Priority spaces take a free slot first
 * in both modes and, with pacing on, are the last to be paused or stopped.
 */
import { describe, expect, it } from 'vitest';
import {
  admit,
  createGovernor,
  DEFAULT_SLOTS,
  DEFAULT_THRESHOLDS,
  slotLine,
  slotTurn,
  type AdmitItem,
  type GovernedSpace,
  type GovernorDeps,
  type GovernorEvent,
  type GovernorSettings,
  type MemoryPoint,
  type SampleStore,
} from '../src';
import { FakeProcesses, MB, SELF, spaceWithTool } from '../src/simulator';

function setup(over: Partial<GovernorDeps> = {}, pacing = false) {
  const t = new FakeProcesses();
  const events: GovernorEvent[] = [];
  const recorded: { level: string; free: number }[] = [];
  const memory = { free: 0.6, swap: 0.1, pressure: 1, total: 32 * 1024 * MB };
  const settings: GovernorSettings = {
    thresholds: DEFAULT_THRESHOLDS,
    slots: { ...DEFAULT_SLOTS, mode: 'fixed', fixed: 5 },
    queuePaused: false,
    keepAwake: false,
    pacing,
  };
  const spaces: GovernedSpace[] = [];
  const turns: { spaceId: string; startedAt: number }[] = [];
  const interrupted: string[] = [];
  const queue: { projectId: string; title: string }[] = [];
  const waiters: { spaceId: string; since: number }[] = [];
  const store = {
    record: (point: MemoryPoint) => void recorded.push({ level: point.level, free: point.free }),
  } as unknown as SampleStore;
  const gov = createGovernor({
    memory: () => ({ ...memory }),
    processes: t,
    selfPid: SELF,
    signal: (pid, s) => t.signal(pid, s),
    emit: (e) => events.push(e),
    store,
    settings: () => settings,
    spaces: () => spaces,
    turns: () => turns,
    interrupt: (id) => interrupted.push(id),
    slotWaiters: () => waiters,
    startQueued: (check: AdmitItem) => {
      const next = queue[0];
      if (!next) return {};
      const a = check({ projectId: next.projectId });
      if (!a.admit) return { heldBy: a.reason };
      queue.shift();
      const id = `spc_q${spaces.length}`;
      spaces.push({ id, projectId: next.projectId, title: next.title, status: 'setting_up' });
      return { started: { itemId: `que_${id}`, spaceId: id, title: next.title } };
    },
    ...over,
  });
  const tool = (id: string, bytes = 900 * MB, priority = false) => {
    if (!spaces.some((x) => x.id === id))
      spaces.push({ id, projectId: 'web', title: id, status: 'working', priority });
    return spaceWithTool(t, id, 'pnpm vitest run', bytes);
  };
  /** A space you started that is set up and has no turn yet. */
  const ready = (id: string, priority = false) =>
    spaces.push({ id, projectId: 'web', title: id, status: 'ready', priority });
  const working = (n: number) => {
    for (let i = 0; i < n; i++)
      spaces.push({ id: `spc_w${i}`, projectId: 'web', title: `w${i}`, status: 'working' });
  };
  return {
    t,
    gov,
    events,
    recorded,
    memory,
    settings,
    spaces,
    turns,
    interrupted,
    queue,
    waiters,
    tool,
    ready,
    working,
  };
}

describe('pacing off', () => {
  it('makes no control decisions at critical, and still records the level, samples and Activity', () => {
    const s = setup();
    const a = s.tool('spc_a', 900 * MB);
    s.tool('spc_b', 600 * MB);
    s.turns.push({ spaceId: 'spc_a', startedAt: 1 }, { spaceId: 'spc_b', startedAt: 2 });
    s.gov.sample(0);
    s.memory.free = 0.05;
    s.memory.pressure = 4;
    for (let i = 1; i <= 60; i++) {
      s.gov.sample(i * 1000);
      s.gov.govern(i * 1000);
    }
    // Nothing paused, killed, stopped or put to sleep.
    expect(s.t.signals).toEqual([]);
    expect(s.t.procs.get(a.heavy.pid)!.stopped).toBe(false);
    expect(s.interrupted).toEqual([]);
    expect(s.gov.status(60_000)).toMatchObject({ pacing: false, editorsAsleep: false, frozen: [] });
    // Watched and recorded as usual.
    expect(s.gov.level()).toBe('emergency');
    expect(s.gov.controlLevel()).toBe('ok');
    expect(s.events.map((e) => e.type)).toContain('governor.level_changed');
    expect(s.recorded.at(-1)).toEqual({ level: 'emergency', free: 0.05 });
    expect(
      s.gov
        .usage()
        ?.spaces.map((u) => u.spaceId)
        .sort(),
    ).toEqual(['spc_a', 'spc_b']);
    expect(s.gov.status(60_000).memory.level).toBe('emergency');
    // A space started by hand gets no note and makes no room.
    expect(s.gov.manualStart(61_000, 'spc_a')).toEqual({
      start: true,
      makeRoom: [],
      offerQueueInstead: false,
    });
  });

  it('5 slots, 6 spaces started: the 6th waits for a slot, first in line, and goes when one frees', () => {
    const s = setup();
    s.working(5);
    s.ready('spc_6');
    const answer = s.gov.slotFor('spc_6', 1000);
    expect(answer).toEqual({ go: false, place: 1, waiting: 1, reason: 'All slots are in use' });
    expect(s.gov.manualStart(1000, 'spc_6').note).toBe(
      'All 5 work slots are in use. Its agent starts when one is free.',
    );
    s.waiters.push({ spaceId: 'spc_6', since: 1000 });
    expect(s.gov.status(1000).slots).toMatchObject({
      used: 5,
      capacity: 5,
      memoryAllows: 0,
      waiting: [{ spaceId: 'spc_6', place: 1, priority: false }],
    });
    s.spaces[0]!.status = 'waiting';
    expect(s.gov.slotFor('spc_6', 2000)).toEqual({ go: true });
    // Let through: it counts as using its slot before its turn shows as working.
    expect(s.gov.status(2000).slots.used).toBe(5);
  });

  it('6 queue items with 5 slots: 5 start with no cooldown or memory check, the 6th waits', async () => {
    const s = setup();
    s.memory.free = 0.1; // critical: pacing off doesn't care
    for (let i = 0; i < 6; i++) s.queue.push({ projectId: 'web', title: `item ${i}` });
    for (let i = 0; i < 6; i++) {
      const started = (await s.gov.admitNext(1000 + i)).started;
      // Each start sets up, then works.
      for (const x of s.spaces) x.status = 'working';
      if (i < 5) expect(started).toBeDefined();
      else expect(started).toBeUndefined();
    }
    expect(s.queue).toHaveLength(1);
    expect(s.gov.status(2000).heldBy).toBe('All slots are in use');
  });

  it('a space waiting for a slot goes before the queue', async () => {
    const s = setup();
    s.working(4);
    s.ready('spc_mine');
    s.waiters.push({ spaceId: 'spc_mine', since: 500 });
    s.queue.push({ projectId: 'web', title: 'queued' });
    expect(await s.gov.admitNext(1000)).toEqual({ heldBy: 'A space is waiting for a slot' });
    expect(s.gov.slotFor('spc_mine', 1000)).toEqual({ go: true });
  });

  it('turning pacing off resumes what is frozen and wakes editors, with an event', () => {
    const s = setup({}, true);
    const a = s.tool('spc_a', 900 * MB);
    s.gov.sample(0);
    s.memory.free = 0.1;
    s.gov.govern(1000);
    expect(s.t.procs.get(a.heavy.pid)!.stopped).toBe(true);
    expect(s.gov.status(1000).editorsAsleep).toBe(true);
    s.settings.pacing = false;
    s.gov.govern(2000);
    expect(s.t.procs.get(a.heavy.pid)!.stopped).toBe(false);
    expect(s.gov.status(2000)).toMatchObject({ pacing: false, editorsAsleep: false, frozen: [] });
    expect(s.events.filter((e) => e.type === 'governor.pacing').map((e) => e.data.on)).toEqual([false]);
  });
});

describe('turning pacing back on', () => {
  it('kills nothing on the spot, freezes from the next tick and waits a full interval to stop a turn', () => {
    const s = setup();
    const a = s.tool('spc_a', 900 * MB);
    s.tool('spc_b', 600 * MB);
    s.turns.push({ spaceId: 'spc_a', startedAt: 1 }, { spaceId: 'spc_b', startedAt: 2 });
    s.gov.sample(0);
    s.memory.free = 0.05;
    for (let i = 1; i <= 30; i++) s.gov.govern(i * 1000);
    expect(s.t.signals).toEqual([]);
    s.settings.pacing = true;
    s.gov.govern(31_000);
    // Resumes the rules: the heaviest group pauses, nothing is killed, no turn stops yet.
    expect(s.t.procs.get(a.heavy.pid)!.stopped).toBe(true);
    expect(s.t.signals.map((x) => x.signal)).not.toContain('SIGKILL');
    expect(s.interrupted).toEqual([]);
    expect(s.events.find((e) => e.type === 'governor.pacing')?.data).toMatchObject({ on: true });
    for (let i = 32; i <= 45; i++) s.gov.govern(i * 1000);
    expect(s.t.signals.map((x) => x.signal)).not.toContain('SIGKILL');
    s.gov.govern(57_000);
    expect(s.interrupted).toHaveLength(1);
  });

  it('a space started by hand under pressure makes room again', () => {
    const s = setup({}, true);
    s.memory.free = 0.2;
    expect(s.gov.manualStart(1000, 'spc_x').makeRoom).toEqual(['sleep-idle-editors', 'hold-queued-starts']);
    expect(s.gov.slotFor('spc_x', 1000)).toEqual({ go: true });
  });
});

describe('priority spaces', () => {
  it('line up first, then by how long each waited', () => {
    expect(
      slotLine([
        { spaceId: 'a', priority: false, since: 1 },
        { spaceId: 'b', priority: true, since: 5 },
        { spaceId: 'c', priority: false, since: 0 },
        { spaceId: 'd', priority: true, since: 2 },
      ]).map((w) => w.spaceId),
    ).toEqual(['d', 'b', 'c', 'a']);
  });

  it('pacing off: a waiting priority space gets the freed slot before an older plain one', () => {
    const s = setup();
    s.working(5);
    s.ready('spc_plain');
    s.ready('spc_prio', true);
    s.waiters.push({ spaceId: 'spc_plain', since: 100 }, { spaceId: 'spc_prio', since: 900 });
    expect(s.gov.status(1000).slots.waiting.map((w) => [w.spaceId, w.place])).toEqual([
      ['spc_prio', 1],
      ['spc_plain', 2],
    ]);
    s.spaces[0]!.status = 'waiting';
    expect(s.gov.slotFor('spc_plain', 1000)).toMatchObject({ go: false, place: 1 });
    expect(s.gov.slotFor('spc_prio', 1000)).toEqual({ go: true });
    // The priority space took the slot: the plain one still waits.
    expect(s.gov.slotFor('spc_plain', 1100)).toMatchObject({ go: false, place: 1 });
  });

  it('pacing off: the queue waits behind a priority space', async () => {
    const s = setup();
    s.working(4);
    s.ready('spc_prio', true);
    s.waiters.push({ spaceId: 'spc_prio', since: 900 });
    s.queue.push({ projectId: 'web', title: 'queued' });
    expect(await s.gov.admitNext(1000)).toEqual({ heldBy: 'A priority space is waiting for a slot' });
  });

  it('slotTurn: a new priority space goes ahead of plain ones already waiting', () => {
    const turn = slotTurn({
      slots: { ...DEFAULT_SLOTS, mode: 'fixed', fixed: 1 },
      others: [],
      waiters: [{ spaceId: 'old', priority: false, since: 0 }],
      space: { spaceId: 'new', projectId: 'web', priority: true },
      now: 10,
    });
    expect(turn).toEqual({ go: true });
  });

  it('pacing on: a priority space is the last to be paused', () => {
    const s = setup({}, true);
    const prio = s.tool('spc_prio', 1500 * MB, true);
    const plain = s.tool('spc_plain', 400 * MB);
    s.gov.sample(0);
    s.memory.free = 0.1;
    s.gov.govern(1000);
    expect(s.t.procs.get(plain.heavy.pid)!.stopped).toBe(true);
    expect(s.t.procs.get(prio.heavy.pid)!.stopped).toBe(false);
    // Still critical with nothing else to pause: the priority space's run is paused too.
    s.gov.govern(5500);
    expect(s.t.procs.get(prio.heavy.pid)!.stopped).toBe(true);
  });

  it("pacing on: a priority space's turn stops only when every running turn is a priority one", () => {
    const s = setup({}, true);
    s.tool('spc_prio', 2000 * MB, true);
    s.tool('spc_plain', 400 * MB);
    s.turns.push({ spaceId: 'spc_plain', startedAt: 1 }, { spaceId: 'spc_prio', startedAt: 2 });
    s.gov.sample(0);
    s.memory.free = 0.1;
    s.gov.govern(1000);
    expect(s.interrupted).toEqual(['spc_plain']);
    s.spaces.find((x) => x.id === 'spc_plain')!.priority = true;
    s.gov.govern(30_000);
    expect(s.interrupted).toEqual(['spc_plain', 'spc_prio']);
  });
});

describe('slots-only admission', () => {
  const base = {
    now: 100_000,
    lastStartAt: 99_000,
    setupRunning: true,
    anyFrozen: true,
    reading: { free: 0.05, swap: 0.9, pressure: 4 },
    slots: { ...DEFAULT_SLOTS, mode: 'fixed' as const, fixed: 2 },
    item: { projectId: 'web' },
    pacing: false,
  };
  it('ignores memory, the cooldown, setups and frozen groups', () => {
    expect(admit({ ...base, work: [{ projectId: 'web', state: 'running' }] })).toEqual({ admit: true });
  });
  it('still keeps to the slots, per-project caps and spaces waiting for a slot', () => {
    const one = [{ projectId: 'web', state: 'running' as const }];
    expect(admit({ ...base, work: [...one, ...one] })).toMatchObject({
      admit: false,
      reason: 'All slots are in use',
    });
    expect(admit({ ...base, slots: { ...base.slots, perProject: { web: 1 } }, work: one })).toMatchObject({
      admit: false,
      reason: 'This project runs at most 1 at once',
      projectFull: true,
    });
    expect(admit({ ...base, work: one, waiting: [{ priority: false }] })).toMatchObject({
      admit: false,
      reason: 'A space is waiting for a slot',
    });
  });
});
