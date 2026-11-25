import { describe, expect, it } from 'vitest';
import {
  createGovernor,
  DEFAULT_SLOTS,
  DEFAULT_THRESHOLDS,
  EDITORS_ASLEEP_MIN_MS,
  HUNG_AFTER_MS,
  LEVEL_HOLD_MS,
  type AdmitItem,
  type FrozenRecord,
  type GovernedSpace,
  type GovernorDeps,
  type GovernorEvent,
  type GovernorSettings,
} from '../src';
import { FakeProcesses, MB, SELF, spaceWithTool } from '../src/simulator';

function setup(over: Partial<GovernorDeps> = {}) {
  const t = new FakeProcesses();
  const events: GovernorEvent[] = [];
  const memory = { free: 0.6, swap: 0.1, pressure: 1, total: 32 * 1024 * MB };
  const settings: GovernorSettings = {
    thresholds: DEFAULT_THRESHOLDS,
    slots: DEFAULT_SLOTS,
    queuePaused: false,
    keepAwake: true,
  };
  const spaces: GovernedSpace[] = [];
  const turns: { spaceId: string; startedAt: number }[] = [];
  const interrupted: string[] = [];
  const awake: string[] = [];
  const queue: { projectId: string; title: string }[] = [];
  const gov = createGovernor({
    memory: () => ({ ...memory }),
    processes: t,
    selfPid: SELF,
    signal: (pid, s) => t.signal(pid, s),
    emit: (e) => events.push(e),
    settings: () => settings,
    spaces: () => spaces,
    turns: () => turns,
    interrupt: (id) => interrupted.push(id),
    startQueued: (admit: AdmitItem) => {
      const next = queue[0];
      if (!next) return {};
      const a = admit({ projectId: next.projectId });
      if (!a.admit) return { heldBy: a.reason };
      queue.shift();
      const id = `spc_q${spaces.length}`;
      spaces.push({ id, projectId: next.projectId, title: next.title, status: 'setting_up' });
      return { started: { itemId: `que_${id}`, spaceId: id, title: next.title } };
    },
    power: {
      acquire: (reason) => (awake.push(`on ${reason}`), 7),
      release: (id) => void awake.push(`off ${id}`),
    },
    ...over,
  });
  /** A working space whose agent runs `cmd` through its shell. */
  const tool = (id: string, cmd?: string, bytes?: number) => {
    if (!spaces.some((x) => x.id === id)) spaces.push({ id, projectId: 'web', title: id, status: 'working' });
    return spaceWithTool(t, id, cmd, bytes);
  };
  return { t, gov, events, memory, settings, spaces, turns, interrupted, awake, queue, tool };
}

describe('the live governor', () => {
  it('freezes the heaviest tool run when critical and resumes it after 10 s of OK', () => {
    const s = setup();
    const a = s.tool('spc_a', 'pnpm vitest run', 900 * MB);
    s.tool('spc_b', 'tsc -b', 300 * MB);
    s.gov.sample(0);
    s.memory.free = 0.12;
    s.gov.govern(1000);
    expect(s.t.procs.get(a.heavy.pid)!.stopped).toBe(true);
    expect(s.t.procs.get(a.shell.pid)!.stopped).toBe(true);
    expect(s.t.procs.get(a.agent.pid)!.stopped).toBe(false);
    expect(s.gov.status(1000).frozen).toEqual([
      expect.objectContaining({ spaceId: 'spc_a', label: 'pnpm vitest run' }),
    ]);
    expect(s.gov.status(1000).editorsAsleep).toBe(true);
    s.memory.free = 0.6;
    s.gov.govern(2000);
    s.gov.govern(12_000);
    expect(s.t.procs.get(a.heavy.pid)!.stopped).toBe(false);
    // Editors that went to sleep stay asleep a while before memory alone wakes them (F-001).
    expect(s.gov.status(12_000).editorsAsleep).toBe(true);
    s.gov.govern(1000 + EDITORS_ASLEEP_MIN_MS);
    expect(s.events.map((e) => e.type)).toEqual([
      'governor.level_changed',
      'governor.froze',
      'governor.editors',
      'governor.level_changed',
      'governor.resumed',
      'governor.editors',
    ]);
  });

  it('keeps one other editor loaded while memory is only tight, none when critical', () => {
    const s = setup();
    s.gov.sample(0);
    s.memory.free = 0.25;
    s.gov.govern(1000);
    expect(s.gov.status(1000)).toMatchObject({ editorsAsleep: true, editorsKeptWarm: 1 });
    s.memory.free = 0.12;
    s.gov.govern(2000);
    expect(s.gov.status(2000)).toMatchObject({ editorsAsleep: true, editorsKeptWarm: 0 });
    const editors = s.events.filter((e) => e.type === 'governor.editors').map((e) => e.data);
    expect(editors).toEqual([
      { asleep: true, reason: 'Memory is tight', keptWarm: 1, level: 'tight', free: 25 },
      { asleep: true, reason: 'Memory is critical', keptWarm: 0, level: 'critical', free: 12 },
    ]);
  });

  it('leaves a tool run smaller than the group size you set alone, and reads a change at once', () => {
    const s = setup();
    s.settings.heavyGroupBytes = 400 * MB;
    const a = s.tool('spc_a', 'tsc -b', 300 * MB);
    s.gov.sample(0);
    s.memory.free = 0.12;
    s.gov.govern(1000);
    expect(s.t.procs.get(a.heavy.pid)!.stopped).toBe(false);
    s.settings.heavyGroupBytes = 100 * MB;
    s.gov.govern(5000);
    expect(s.t.procs.get(a.heavy.pid)!.stopped).toBe(true);
  });

  it('never signals protected processes or anything without the space marker', () => {
    const s = setup();
    s.tool('spc_a', 'pnpm build', 900 * MB);
    const reh = s.t.add({ ppid: SELF, name: 'node', env: { STRUKT_PROCESS: 'reh' }, footprint: 2000 * MB });
    const other = s.t.add({ ppid: 1, name: 'Xcode', footprint: 4000 * MB });
    s.gov.sample(0);
    s.memory.free = 0.05;
    for (let i = 1; i <= 40; i++) s.gov.govern(i * 1000);
    const signalled = new Set(s.t.signals.map((x) => x.pid));
    expect(signalled.has(reh.pid)).toBe(false);
    expect(signalled.has(other.pid)).toBe(false);
    expect(signalled.has(SELF)).toBe(false);
    for (const p of s.t.procs.values())
      if (p.env.STRUKT_SPACE_ID === undefined) expect(p.stopped).toBe(false);
  });

  it("doesn't signal a pid that now belongs to another process", () => {
    const s = setup();
    const a = s.tool('spc_a', 'pnpm build', 900 * MB);
    s.gov.sample(0);
    // The tool exits and its pid is reused by something else before the governor acts.
    s.t.procs.delete(a.heavy.pid);
    s.t.procs.delete(a.shell.pid);
    s.t.add({ pid: a.heavy.pid, ppid: 1, name: 'Mail', startMs: 99_999 });
    s.memory.free = 0.1;
    s.gov.govern(1000);
    expect(s.t.signals).toEqual([]);
    expect(s.gov.status(1000).frozen).toEqual([]);
  });

  it('starts queued work only with room: cooldown, slots, paused queue, memory', async () => {
    const s = setup();
    s.queue.push({ projectId: 'web', title: 'One' }, { projectId: 'web', title: 'Two' });
    s.gov.sample(0);
    expect((await s.gov.admitNext(0)).started?.title).toBe('One');
    // The first is still setting up, and the cooldown runs.
    expect(await s.gov.admitNext(10_000)).toEqual({ heldBy: 'Waiting for the last start to settle' });
    s.spaces[0]!.status = 'working';
    expect(await s.gov.admitNext(46_000)).toMatchObject({ started: { title: 'Two' } });
    s.queue.push({ projectId: 'web', title: 'Three' });
    s.settings.queuePaused = true;
    expect(await s.gov.admitNext(200_000)).toEqual({ heldBy: 'The queue is paused' });
    s.settings.queuePaused = false;
    s.spaces[1]!.status = 'working';
    s.memory.free = 0.4;
    s.gov.sample(200_000);
    expect(await s.gov.admitNext(200_000)).toEqual({ heldBy: 'Needs 45% free memory' });
    s.settings.slots = { ...DEFAULT_SLOTS, perProject: { web: 2 } };
    s.memory.free = 0.6;
    s.gov.sample(300_000);
    expect(await s.gov.admitNext(300_000)).toEqual({ heldBy: 'This project runs at most 2 at once' });
    expect(s.gov.status(300_000).slots).toMatchObject({ used: 2, capacity: 4, memoryAllows: 1 });
  });

  it('never holds back a space you start, and makes room for it under pressure', async () => {
    const s = setup();
    s.memory.free = 0.2;
    s.gov.sample(0);
    const answer = s.gov.manualStart(0, 'spc_mine');
    expect(answer.start).toBe(true);
    expect(answer.offerQueueInstead).toBe(true);
    expect(s.gov.status(0).editorsAsleep).toBe(true);
    s.memory.free = 0.6;
    s.queue.push({ projectId: 'web', title: 'Queued' });
    expect(await s.gov.admitNext(30_000)).toEqual({ heldBy: 'Making room for a space you started' });
    // Tight lasts its hold before memory eases to OK.
    const later = LEVEL_HOLD_MS + 1000;
    s.gov.govern(later);
    expect((await s.gov.admitNext(later)).started?.title).toBe('Queued');
    expect(s.gov.manualStart(later).makeRoom).toEqual([]);
  });

  it('interrupts the newest turn at critical when more than one runs, one per 20 s', () => {
    const s = setup();
    s.turns.push({ spaceId: 'old', startedAt: 1 }, { spaceId: 'new', startedAt: 5 });
    s.gov.sample(0);
    s.memory.free = 0.1;
    s.gov.govern(1000);
    s.gov.govern(2000);
    expect(s.interrupted).toEqual(['new']);
    s.gov.govern(21_000);
    expect(s.interrupted).toEqual(['new', 'new']);
    s.turns.pop();
    s.gov.govern(50_000);
    expect(s.interrupted).toHaveLength(2);
  });

  it('keeps the Mac awake only while a turn runs', () => {
    const s = setup();
    expect(s.gov.keepAwake(0)).toBe(false);
    s.turns.push({ spaceId: 'a', startedAt: 0 });
    expect(s.gov.keepAwake(1)).toBe(true);
    expect(s.gov.keepAwake(2)).toBe(true);
    s.turns.pop();
    expect(s.gov.keepAwake(3)).toBe(false);
    s.settings.keepAwake = false;
    s.turns.push({ spaceId: 'a', startedAt: 0 });
    expect(s.gov.keepAwake(4)).toBe(false);
    expect(s.awake).toEqual(['on Strukt: an AI turn is running', 'off 7']);
  });

  it('keeps the Mac awake through a usage limit only when you asked for it', () => {
    let waiting = true;
    const s = setup({ waitingForLimit: () => waiting });
    expect(s.gov.keepAwake(0)).toBe(false);
    s.settings.keepAwakeThroughLimit = true;
    expect(s.gov.keepAwake(1)).toBe(true);
    waiting = false;
    expect(s.gov.keepAwake(2)).toBe(false);
    expect(s.awake).toEqual(['on Strukt: work carries on when a usage limit resets', 'off 7']);
  });

  it('reports the warm editors setting for the window, two when it is not set', () => {
    const s = setup();
    expect(s.gov.status(0).warmEditors).toBe(2);
    s.settings.warmEditors = 5;
    expect(s.gov.status(1).warmEditors).toBe(5);
  });

  it('runs one space at a time in low-bandwidth mode', () => {
    const s = setup();
    s.settings.slots = { ...DEFAULT_SLOTS, lowBandwidth: true };
    expect(s.gov.status(0).slots.capacity).toBe(1);
  });

  it('stops a one-shot command quiet for 10 minutes, but not a server', () => {
    const s = setup();
    const a = s.tool('spc_a', 'pnpm test', 300 * MB);
    const env = { STRUKT_SPACE_ID: 'spc_a' };
    const devShell = s.t.add({
      ppid: a.agent.pid,
      name: 'zsh',
      env,
      args: ['zsh', '-c', "eval 'npm run dev'"],
    });
    s.t.add({ ppid: devShell.pid, name: 'node', env, args: ['node', 'vite'] });
    s.gov.sample(0);
    s.gov.stopHung(0);
    s.gov.sample(HUNG_AFTER_MS - 1000);
    expect(s.gov.stopHung(HUNG_AFTER_MS - 1000)).toEqual([]);
    s.gov.sample(HUNG_AFTER_MS + 1000);
    expect(s.gov.stopHung(HUNG_AFTER_MS + 1000)).toHaveLength(1);
    expect(s.t.procs.has(a.heavy.pid)).toBe(false);
    expect(s.t.procs.has(devShell.pid)).toBe(true);
    expect(s.events.at(-1)).toMatchObject({ type: 'governor.hung_stopped', data: { label: 'pnpm test' } });
  });

  it("stops processes left behind by archived spaces only, and never another Strukt's", () => {
    const s = setup();
    s.t.add({ pid: SELF, ppid: 1, name: 'node' });
    const gone = s.t.add({ ppid: 1, name: 'node', env: { STRUKT_SPACE_ID: 'spc_gone' } });
    const live = s.t.add({ ppid: 1, name: 'node', env: { STRUKT_SPACE_ID: 'spc_live' } });
    // Another Strukt's space (another data folder): not ours, never touched.
    const foreign = s.t.add({ ppid: 1, name: 'node', env: { STRUKT_SPACE_ID: 'spc_elsewhere' } });
    s.spaces.push(
      { id: 'spc_live', projectId: 'web', title: 'Live', status: 'ready' },
      { id: 'spc_gone', projectId: 'web', title: 'Gone', status: 'archived' },
    );
    s.gov.sample(0);
    expect(s.gov.stopStrays(0)).toHaveLength(1);
    expect(s.t.procs.has(gone.pid)).toBe(false);
    expect(s.t.procs.has(live.pid)).toBe(true);
    expect(s.t.procs.has(foreign.pid)).toBe(true);
  });

  it('resumes everything it froze when it closes', () => {
    const s = setup();
    const a = s.tool('spc_a', 'pnpm build', 900 * MB);
    s.turns.push({ spaceId: 'spc_a', startedAt: 0 });
    s.gov.keepAwake(0);
    s.gov.sample(0);
    s.memory.free = 0.1;
    s.gov.govern(1000);
    expect(s.t.procs.get(a.heavy.pid)!.stopped).toBe(true);
    s.gov.close(2000);
    expect(s.t.procs.get(a.heavy.pid)!.stopped).toBe(false);
    expect(s.awake.at(-1)).toBe('off 7');
  });

  it('records a sample with per-space usage', () => {
    const recorded: unknown[] = [];
    const s = setup({
      store: {
        record: (p, u) => recorded.push([p.level, u?.spaces.map((x) => x.spaceId)]),
        timeline: () => [],
        spaceTimeline: () => [],
        prune: () => 0,
      },
    });
    s.tool('spc_a');
    s.gov.sample(5);
    expect(recorded).toEqual([['ok', ['spc_a']]]);
    expect(s.gov.status(5)).toMatchObject({ struktBytes: 120 * MB, sampledAt: 5 });
  });
});

describe('frozen processes after a crash', () => {
  /** A store that keeps what it was given, like the daemon's file. */
  const memoryStore = () => {
    let saved: FrozenRecord[] = [];
    return {
      load: () => saved.map((r) => ({ ...r, members: r.members.map((m) => ({ ...m })) })),
      save: (groups: FrozenRecord[]) => void (saved = groups),
      saved: () => saved,
    };
  };

  it('writes frozen groups down as they freeze and resume', () => {
    const store = memoryStore();
    const s = setup({ frozenStore: store });
    const a = s.tool('spc_a', 'pnpm vitest run', 900 * MB);
    s.gov.sample(0);
    s.memory.free = 0.12;
    s.gov.govern(1000);
    expect(store.saved()).toEqual([
      {
        spaceId: 'spc_a',
        members: expect.arrayContaining([{ pid: a.heavy.pid, startMs: a.heavy.startMs }]),
      },
    ]);
    s.memory.free = 0.6;
    s.gov.govern(2000);
    s.gov.govern(12_000);
    expect(store.saved()).toEqual([]);
  });

  it('resumes what a crashed engine left stopped, at the next start', () => {
    const store = memoryStore();
    const first = setup({ frozenStore: store });
    const a = first.tool('spc_a', 'pnpm vitest run', 900 * MB);
    first.gov.sample(0);
    first.memory.free = 0.12;
    first.gov.govern(1000);
    expect(first.t.procs.get(a.heavy.pid)!.stopped).toBe(true);
    // The engine dies here: close() never runs. A new one starts over the same processes.
    const second = setup({
      frozenStore: store,
      processes: first.t,
      signal: (pid, sig) => first.t.signal(pid, sig),
    });
    second.spaces.push(...first.spaces);
    expect(second.gov.recover(5000)).toBeGreaterThan(0);
    expect(first.t.procs.get(a.heavy.pid)!.stopped).toBe(false);
    expect(first.t.procs.get(a.shell.pid)!.stopped).toBe(false);
    expect(store.saved()).toEqual([]);
    expect(second.events.map((e) => e.type)).toContain('governor.recovered');
  });

  it('resumes stopped tool runs it has no record of, and leaves everything else alone', () => {
    const s = setup({ frozenStore: memoryStore() });
    const a = s.tool('spc_a', 'pnpm vitest run', 900 * MB);
    // Stopped before the old engine could write it down.
    a.heavy.stopped = true;
    // Not ours to touch: a protected process and something without the space marker.
    const reh = s.t.add({ ppid: SELF, name: 'node', env: { STRUKT_PROCESS: 'reh' }, stopped: true });
    const other = s.t.add({ ppid: 1, name: 'vim', stopped: true });
    expect(s.gov.recover(0)).toBe(1);
    expect(a.heavy.stopped).toBe(false);
    expect(reh.stopped).toBe(true);
    expect(other.stopped).toBe(true);
    expect(s.t.signals.map((x) => x.pid)).toEqual([a.heavy.pid]);
  });

  it('does not resume a recorded pid that now belongs to another process', () => {
    const store = memoryStore();
    store.save([{ spaceId: 'spc_a', members: [{ pid: 4242, startMs: 1 }] }]);
    const s = setup({ frozenStore: store });
    // Same pid, started later, not a space's process.
    const reused = s.t.add({ pid: 4242, ppid: 1, name: 'mail', startMs: 99_999, stopped: true });
    expect(s.gov.recover(0)).toBe(0);
    expect(reused.stopped).toBe(true);
    expect(s.t.signals).toEqual([]);
  });
});

describe('memory swinging around the tight line (F-001)', () => {
  it('sleeps and wakes editors at most once per several minutes, not on every swing', () => {
    const s = setup();
    s.gov.sample(0);
    // What the diagnostics showed: free memory at 30% for a minute or so, then 33–34% for a
    // minute or so, over and over. Loading the editors after a wake costs another 4 points for
    // about 10 s. One engine tick every 5 s, for 40 minutes.
    const swings = [70, 150, 45, 120, 180, 60, 90, 130, 75, 160, 50, 110, 140, 65, 170, 85];
    const highs = [0.33, 0.34, 0.335, 0.34];
    let wokeAt = -Infinity;
    let wasAsleep = false;
    const changes: { at: number; asleep: boolean }[] = [];
    const end = 40 * 60_000;
    let next = 0;
    let swing = 0;
    let high = false;
    for (let at = 0; at <= end; at += 5000) {
      if (at >= next) {
        high = !high;
        next = at + swings[swing % swings.length]! * 1000;
        swing++;
      }
      const base = high ? highs[swing % highs.length]! : 0.299;
      s.memory.free = at - wokeAt < 10_000 ? base - 0.04 : base;
      s.gov.sample(at);
      s.gov.govern(at);
      const asleep = s.gov.status(at).editorsAsleep;
      if (asleep !== wasAsleep) {
        changes.push({ at, asleep });
        if (!asleep) wokeAt = at;
        wasAsleep = asleep;
      }
    }
    // Before the tuning this pattern slept and woke the editors on almost every swing (22
    // changes, some only 8–10 s apart). Now: a few, each at least 3 minutes after the last.
    expect(changes.length).toBeGreaterThan(0);
    expect(changes.length).toBeLessThanOrEqual(6);
    for (let i = 1; i < changes.length; i++)
      expect(changes[i]!.at - changes[i - 1]!.at).toBeGreaterThanOrEqual(3 * 60_000);
    const levels = s.events.filter((e) => e.type === 'governor.level_changed');
    expect(levels.length).toBeLessThanOrEqual(6);
  });

  it('still sleeps editors at once when memory turns critical right after they woke', () => {
    const s = setup();
    s.gov.sample(0);
    s.memory.free = 0.25;
    s.gov.govern(0);
    s.memory.free = 0.6;
    const woke = EDITORS_ASLEEP_MIN_MS + LEVEL_HOLD_MS;
    s.gov.govern(woke);
    expect(s.gov.status(woke).editorsAsleep).toBe(false);
    // Tight a moment later: they stay awake (the dwell).
    s.memory.free = 0.28;
    s.gov.govern(woke + 5000);
    expect(s.gov.status(woke + 5000).editorsAsleep).toBe(false);
    // Critical: no dwell.
    s.memory.free = 0.12;
    s.gov.govern(woke + 10_000);
    expect(s.gov.status(woke + 10_000)).toMatchObject({ editorsAsleep: true, editorsKeptWarm: 0 });
  });
});
