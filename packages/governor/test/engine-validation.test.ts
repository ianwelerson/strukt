/**
 * The engine under memory pressure (brief 9), with the governor's fake process table and memory
 * readings, plus two checks on real processes (macOS only): admission at each memory level, queued
 * work starting once memory frees, a frozen space resuming with its state, editors sleeping and
 * waking as designed, a runaway space never costing a quiet one first, and the governor's numbers
 * next to `ps`.
 */
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  admit,
  createGovernor,
  DEFAULT_SLOTS,
  DEFAULT_THRESHOLDS,
  EDITORS_ASLEEP_MIN_MS,
  LEVEL_HOLD_MS,
  manualStart,
  nativeProcessSource,
  scanProcesses,
  type AdmitItem,
  type GovernedSpace,
  type GovernorDeps,
  type GovernorEvent,
  type GovernorSettings,
} from '../src';
import { FakeProcesses, MB, SELF, spaceWithTool } from '../src/simulator';

function setup(over: Partial<GovernorDeps> = {}) {
  const t = new FakeProcesses();
  const events: GovernorEvent[] = [];
  const memory = { free: 0.6, swap: 0.1, pressure: 1, total: 16 * 1024 * MB };
  const settings: GovernorSettings = {
    thresholds: DEFAULT_THRESHOLDS,
    slots: DEFAULT_SLOTS,
    queuePaused: false,
    keepAwake: false,
  };
  const spaces: GovernedSpace[] = [];
  const turns: { spaceId: string; startedAt: number }[] = [];
  const interrupted: string[] = [];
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
  const tool = (id: string, cmd?: string, bytes?: number) => {
    if (!spaces.some((x) => x.id === id)) spaces.push({ id, projectId: 'web', title: id, status: 'working' });
    return spaceWithTool(t, id, cmd, bytes);
  };
  return { t, gov, events, memory, settings, spaces, turns, interrupted, queue, tool };
}

describe('admission at each memory level', () => {
  const reading = (free: number, pressure = 1) => ({ free, swap: 0.1, pressure });
  const base = {
    now: 100_000,
    slots: DEFAULT_SLOTS,
    work: [],
    item: { projectId: 'web' },
    setupRunning: false,
    anyFrozen: false,
  } as const;

  it.each([
    [0.6, 'ok', true, undefined],
    [0.44, 'ok', false, 'Needs 45% free memory'],
    [0.25, 'tight', false, 'Memory is tight'],
    [0.12, 'critical', false, 'Memory is critical'],
    [0.05, 'emergency', false, 'Memory is emergency'],
  ] as const)('%s free (%s): starts new queued work: %s', (free, _level, ok, reason) => {
    const a = admit({ ...base, reading: reading(free) });
    expect(a.admit).toBe(ok);
    if (!a.admit) expect(a.reason).toBe(reason);
    // Work that carries on needs only OK, never the 45% a new start needs.
    const carryOn = admit({ ...base, reading: reading(free), item: { projectId: 'web', continuing: true } });
    expect(carryOn.admit).toBe(free >= DEFAULT_THRESHOLDS.tightBelow);
    // A space you start yourself always starts; under pressure it makes room first.
    const mine = manualStart(reading(free));
    expect(mine.start).toBe(true);
    expect(mine.makeRoom.length > 0).toBe(free < DEFAULT_THRESHOLDS.tightBelow);
  });

  it('counts kernel pressure as tight even with free memory', () => {
    expect(admit({ ...base, reading: reading(0.6, 2) })).toMatchObject({ admit: false, level: 'tight' });
    expect(admit({ ...base, reading: reading(0.6, 4) })).toMatchObject({ admit: false, level: 'critical' });
  });

  it('holds queued work while memory is short and starts it once memory frees', async () => {
    const s = setup();
    s.queue.push({ projectId: 'web', title: 'Waiting for memory' });
    // Each level lasts its hold (ADR 0005) before memory eases to the next.
    let at = 0;
    for (const [free, held] of [
      [0.05, 'Memory is emergency'],
      [0.12, 'Memory is critical'],
      [0.25, 'Memory is tight'],
      [0.4, 'Needs 45% free memory'],
    ] as const) {
      s.memory.free = free;
      s.gov.sample(at);
      expect(await s.gov.admitNext(at), String(free)).toEqual({ heldBy: held });
      expect(s.gov.status(at).slots.memoryAllows).toBe(0);
      at += LEVEL_HOLD_MS;
    }
    expect(s.queue).toHaveLength(1);
    s.memory.free = 0.55;
    s.gov.sample(at);
    expect(s.gov.status(at).slots.memoryAllows).toBe(1);
    expect(await s.gov.admitNext(at)).toMatchObject({ started: { title: 'Waiting for memory' } });
    expect(s.events.some((e) => e.type === 'governor.started')).toBe(true);
  });
});

describe('a frozen space', () => {
  it('resumes with its state: the same processes, never killed, its space still working', () => {
    const s = setup();
    const a = s.tool('spc_a', 'pnpm vitest run', 900 * MB);
    a.heavy.cpuNs = 5e9;
    s.gov.sample(0);
    s.memory.free = 0.12;
    s.gov.govern(1000);
    expect(s.t.procs.get(a.heavy.pid)?.stopped).toBe(true);
    expect(s.gov.status(1000).frozen).toHaveLength(1);
    // Memory stays critical a while: still frozen, nothing killed (killing needs an emergency).
    for (let at = 4000; at <= 40_000; at += 3000) s.gov.govern(at);
    expect(s.t.signals.filter((x) => x.signal !== 'SIGSTOP')).toEqual([]);
    s.memory.free = 0.6;
    s.gov.govern(41_000);
    expect(s.t.procs.get(a.heavy.pid)?.stopped).toBe(true);
    s.gov.govern(51_000);
    const heavy = s.t.procs.get(a.heavy.pid);
    expect(heavy).toMatchObject({ pid: a.heavy.pid, stopped: false, footprint: 900 * MB, cpuNs: 5e9 });
    expect(s.t.procs.get(a.shell.pid)?.stopped).toBe(false);
    expect(s.t.procs.get(a.agent.pid)?.stopped).toBe(false);
    expect(s.t.signals.map((x) => x.signal).sort()).toEqual(['SIGCONT', 'SIGCONT', 'SIGSTOP', 'SIGSTOP']);
    expect(s.spaces.find((x) => x.id === 'spc_a')?.status).toBe('working');
    expect(s.gov.status(51_000).frozen).toEqual([]);
  });
});

describe('editors', () => {
  it('sleep from tight on, keep one warm only while tight, and wake once nothing is frozen', () => {
    const s = setup();
    const a = s.tool('spc_a', 'pnpm vitest run', 900 * MB);
    s.gov.sample(0);
    s.memory.free = 0.25;
    s.gov.govern(1000);
    expect(s.gov.status(1000)).toMatchObject({ editorsAsleep: true, editorsKeptWarm: 1 });
    s.memory.free = 0.12;
    s.gov.govern(2000);
    expect(s.gov.status(2000)).toMatchObject({ editorsAsleep: true, editorsKeptWarm: 0 });
    expect(s.t.procs.get(a.heavy.pid)?.stopped).toBe(true);
    // OK again, but a group is still frozen: editors wait for it to resume.
    s.memory.free = 0.6;
    s.gov.govern(3000);
    expect(s.gov.level()).toBe('ok');
    expect(s.gov.status(3000).editorsAsleep).toBe(true);
    s.gov.govern(13_000);
    expect(s.t.procs.get(a.heavy.pid)?.stopped).toBe(false);
    // Nothing frozen, but editors that went to sleep stay asleep a while (F-001).
    s.gov.govern(14_000);
    expect(s.gov.status(14_000).editorsAsleep).toBe(true);
    s.gov.govern(1000 + EDITORS_ASLEEP_MIN_MS);
    expect(s.gov.status(1000 + EDITORS_ASLEEP_MIN_MS)).toMatchObject({
      editorsAsleep: false,
      editorsKeptWarm: 0,
    });
    expect(s.events.filter((e) => e.type === 'governor.editors').map((e) => e.data.asleep)).toEqual([
      true,
      true,
      false,
    ]);
  });
});

describe('one space never costs another first', () => {
  it('freezes the runaway space and interrupts its turn, never the quiet one', () => {
    const s = setup();
    // The runaway: a test run growing without end. The quiet space: its agent and a small tool run.
    const runaway = s.tool('spc_runaway', 'pnpm vitest run --watch', 400 * MB);
    const quiet = s.tool('spc_quiet', 'git status', 30 * MB);
    // The quiet space's turn started last, so "the newest turn" alone would pick it.
    s.turns.push({ spaceId: 'spc_runaway', startedAt: 1 }, { spaceId: 'spc_quiet', startedAt: 5 });
    s.gov.sample(0);
    for (let at = 1000, grow = 400; at <= 60_000; at += 1000, grow += 150) {
      runaway.heavy.footprint = grow * MB;
      s.memory.free = Math.max(0.03, 0.6 - grow / 8000);
      s.gov.sample(at);
      s.gov.govern(at);
    }
    const quietPids = [quiet.agent.pid, quiet.shell.pid, quiet.heavy.pid];
    expect(s.t.signals.filter((x) => quietPids.includes(x.pid))).toEqual([]);
    expect(s.t.procs.get(runaway.heavy.pid)?.stopped ?? 'killed').not.toBe(false);
    expect(s.interrupted.length).toBeGreaterThan(0);
    expect(s.interrupted.every((id) => id === 'spc_runaway')).toBe(true);
  });

  it('still interrupts the newest turn when the spaces use about the same memory', () => {
    const s = setup();
    s.tool('spc_a', 'pnpm build', 600 * MB);
    s.tool('spc_b', 'pnpm build', 600 * MB);
    s.turns.push({ spaceId: 'spc_a', startedAt: 1 }, { spaceId: 'spc_b', startedAt: 5 });
    s.gov.sample(0);
    s.memory.free = 0.12;
    s.gov.govern(1000);
    expect(s.interrupted).toEqual(['spc_b']);
  });
});

// ----- real processes (macOS) -----

const children: ChildProcess[] = [];
const dirs: string[] = [];
afterEach(() => {
  for (const c of children.splice(0)) c.kill('SIGKILL');
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** An agent (this test's child) whose shell runs a tool holding ~200 MB and counting into a file. */
async function realSpace(spaceId: string) {
  const dir = mkdtempSync(join(tmpdir(), 'strukt-gov-real-'));
  dirs.push(dir);
  const counter = join(dir, 'count');
  const toolFile = join(dir, 'tool.js');
  writeFileSync(
    toolFile,
    `const b = Buffer.alloc(200 * 1024 * 1024, 1); let n = 0;
     setInterval(() => require('fs').writeFileSync(${JSON.stringify(counter)}, String(++n + b[0] - 1)), 20);`,
  );
  const agent = spawn(
    process.execPath,
    [
      '-e',
      `require('child_process').spawn('/bin/sh', ['-c', ${JSON.stringify(`eval '${process.execPath} ${toolFile}'`)}], { stdio: 'ignore' });
       setInterval(() => {}, 1000);`,
    ],
    { env: { ...process.env, STRUKT_SPACE_ID: spaceId }, stdio: 'ignore' },
  );
  children.push(agent);
  const groups = () =>
    scanProcesses(nativeProcessSource(), process.pid, Date.now()).groups.filter((g) => g.spaceId === spaceId);
  for (let i = 0; i < 100; i++) {
    await new Promise((r) => setTimeout(r, 50));
    const g = groups().find((x) => x.kind === 'tool');
    if (g && g.bytes > 150 * MB) break;
  }
  const count = () => {
    try {
      return Number(readFileSync(counter, 'utf8') || 0);
    } catch {
      return 0;
    }
  };
  return { agent, groups, count };
}

const psRssBytes = (pid: number) =>
  Number(execFileSync('ps', ['-o', 'rss=', '-p', String(pid)], { encoding: 'utf8' }).trim()) * 1024;
const psStat = (pid: number) =>
  execFileSync('ps', ['-o', 'stat=', '-p', String(pid)], { encoding: 'utf8' }).trim();
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe.runIf(process.platform === 'darwin')('real processes', () => {
  it("measures a space's tool run close to what ps says", async () => {
    const space = await realSpace('spc_real_measure');
    const tool = space.groups().find((g) => g.kind === 'tool')!;
    try {
      expect(tool.bytes).toBeGreaterThan(150 * MB);
      const rss = tool.processes.reduce((n, p) => n + psRssBytes(p.pid), 0);
      // The governor reads each process's physical footprint, ps its resident size: they agree
      // within a third for a process that touched its memory.
      expect(tool.bytes / rss).toBeGreaterThan(0.66);
      expect(tool.bytes / rss).toBeLessThan(1.5);
    } finally {
      for (const p of tool.processes) process.kill(p.pid, 'SIGKILL');
    }
  });

  it('freezes a real tool run under pressure and resumes it where it was', async () => {
    const spaceId = 'spc_real_freeze';
    const space = await realSpace(spaceId);
    const memory = { free: 0.6, swap: 0, pressure: 1, total: 16 * 1024 * MB };
    const events: GovernorEvent[] = [];
    const gov = createGovernor({
      memory: () => ({ ...memory }),
      processes: nativeProcessSource(),
      selfPid: process.pid,
      signal: (pid, sig) => process.kill(pid, sig),
      emit: (e) => events.push(e),
      onError: (e, c) =>
        events.push({ type: `error ${c} ${String(e)}`, data: {} } as unknown as GovernorEvent),
      settings: () => ({
        thresholds: DEFAULT_THRESHOLDS,
        slots: DEFAULT_SLOTS,
        queuePaused: false,
        keepAwake: false,
      }),
      spaces: () => [{ id: spaceId, projectId: 'web', title: 'Real', status: 'working' }],
      turns: () => [],
      interrupt: () => {},
    });
    const tool = space.groups().find((g) => g.kind === 'tool')!;
    const heavy = [...tool.processes].sort((a, b) => b.bytes - a.bytes)[0]!;
    try {
      gov.sample(0);
      memory.free = 0.1;
      gov.govern(1000);
      expect(events.map((e) => e.type)).toContain('governor.froze');
      expect(psStat(heavy.pid)).toContain('T');
      await wait(150);
      const at = space.count();
      await wait(300);
      expect(space.count()).toBe(at);
      memory.free = 0.6;
      gov.govern(2000);
      gov.govern(12_000);
      expect(psStat(heavy.pid)).not.toContain('T');
      await wait(300);
      // The same process carries on from its count: nothing restarted.
      expect(space.count()).toBeGreaterThan(at);
      expect(space.count()).toBeLessThan(at + 100);
      expect(
        space
          .groups()
          .find((g) => g.kind === 'tool')
          ?.processes.map((p) => p.pid),
      ).toContain(heavy.pid);
    } finally {
      gov.close(Date.now());
      for (const p of tool.processes) process.kill(p.pid, 'SIGKILL');
    }
  });
});
