import { describe, expect, it } from 'vitest';
import {
  createGovernor,
  DEFAULT_SLOTS,
  DEFAULT_TERMINAL_WARN,
  DEFAULT_THRESHOLDS,
  terminalLimit,
  TERMINAL_WARN_FLOOR_BYTES,
  type GovernedSpace,
  type GovernorEvent,
  type GovernorSettings,
} from '../src';
import { FakeProcesses, MB, SELF } from '../src/simulator';

const GB = 1024 * MB;

/** An editor server with a terminal host, and a space's terminal running `node vite`. */
function setup(total = 16 * GB) {
  const t = new FakeProcesses();
  const events: GovernorEvent[] = [];
  const memory = { free: 0.6, swap: 0.1, pressure: 1, total };
  const settings: GovernorSettings = {
    thresholds: DEFAULT_THRESHOLDS,
    slots: DEFAULT_SLOTS,
    queuePaused: false,
    keepAwake: false,
  };
  const spaces: GovernedSpace[] = [
    { id: 'spc_a', projectId: 'prj', title: 'A', status: 'paused' },
    { id: 'spc_b', projectId: 'prj', title: 'B', status: 'paused' },
  ];
  const gov = createGovernor({
    memory: () => ({ ...memory }),
    processes: t,
    selfPid: SELF,
    signal: (pid, s) => t.signal(pid, s),
    emit: (e) => events.push(e),
    settings: () => settings,
    spaces: () => spaces,
    turns: () => [],
    interrupt: () => {},
  });
  const reh = t.add({ ppid: SELF, name: 'node', env: { STRUKT_PROCESS: 'reh' }, footprint: 90 * MB });
  const ptyHost = t.add({
    ppid: reh.pid,
    name: 'node',
    env: { STRUKT_PROCESS: 'reh' },
    args: ['node', '--type=ptyHost'],
  });
  /** A terminal in `spaceId` running a dev server of `bytes`. */
  const terminal = (spaceId: string, bytes: number) => {
    const env = { STRUKT_PROCESS: 'terminal', STRUKT_SPACE_ID: spaceId };
    const shell = t.add({ ppid: ptyHost.pid, name: 'zsh', env, footprint: 5 * MB });
    const server = t.add({ ppid: shell.pid, name: 'node', env, footprint: bytes, args: ['node', 'vite'] });
    return { shell, server };
  };
  let now = 0;
  const tick = () => {
    now += 5000;
    gov.sample(now);
    return gov.status(now).terminals;
  };
  return { t, gov, events, memory, settings, terminal, tick };
}

describe('heavy terminals', () => {
  it('scales the line with the Mac and lowers it when memory is tight', () => {
    expect(terminalLimit(16 * GB, 'ok', DEFAULT_TERMINAL_WARN)).toBe(Math.round(1.6 * GB));
    expect(terminalLimit(64 * GB, 'ok', DEFAULT_TERMINAL_WARN)).toBe(Math.round(6.4 * GB));
    expect(terminalLimit(16 * GB, 'tight', DEFAULT_TERMINAL_WARN)).toBe(Math.round(0.64 * GB));
    // Never below the floor, and a tight share above the normal one never raises the line.
    expect(terminalLimit(4 * GB, 'critical', DEFAULT_TERMINAL_WARN)).toBe(TERMINAL_WARN_FLOOR_BYTES);
    expect(terminalLimit(16 * GB, 'tight', { on: true, share: 0.05, tightShare: 0.2 })).toBe(
      Math.round(0.8 * GB),
    );
  });

  it('marks a space after two samples over the line, with what runs there', () => {
    const { terminal, tick, events } = setup();
    terminal('spc_a', 2 * GB);
    terminal('spc_b', 300 * MB);
    expect(tick()).toEqual([]);
    const marked = tick();
    expect(marked.map((h) => h.spaceId)).toEqual(['spc_a']);
    expect(marked[0]!.bytes).toBe(2 * GB + 5 * MB);
    expect(marked[0]!.processes[0]).toMatchObject({ name: 'node', command: 'node vite', bytes: 2 * GB });
    expect(events.filter((e) => e.type === 'governor.terminals_heavy')).toEqual([
      expect.objectContaining({
        subjectId: 'spc_a',
        data: expect.objectContaining({ bytes: 2 * GB + 5 * MB }),
      }),
    ]);
    // Still heavy: marked, and the event isn't repeated.
    tick();
    expect(events.filter((e) => e.type === 'governor.terminals_heavy')).toHaveLength(1);
  });

  it("doesn't flap around the line", () => {
    const { terminal, tick } = setup();
    const { server } = terminal('spc_a', 1.7 * GB);
    tick();
    expect(tick()).toHaveLength(1);
    // Just under the line, or one sample well under: still marked.
    server.footprint = 1.5 * GB;
    expect(tick()).toHaveLength(1);
    server.footprint = 0.5 * GB;
    expect(tick()).toHaveLength(1);
    server.footprint = 1.7 * GB;
    expect(tick()).toHaveLength(1);
    // Two samples in a row under 80% of the line: the mark goes.
    server.footprint = 1 * GB;
    expect(tick()).toHaveLength(1);
    expect(tick()).toHaveLength(0);
    // One sample over isn't enough to come back.
    server.footprint = 1.7 * GB;
    expect(tick()).toHaveLength(0);
    server.footprint = 1 * GB;
    expect(tick()).toHaveLength(0);
  });

  it('marks sooner while memory is tight', () => {
    const { terminal, tick, memory } = setup();
    terminal('spc_a', 900 * MB);
    tick();
    expect(tick()).toEqual([]);
    memory.free = 0.2;
    tick();
    const marked = tick();
    expect(marked.map((h) => h.spaceId)).toEqual(['spc_a']);
    expect(marked[0]!.limit).toBe(Math.round(0.64 * GB));
  });

  it('forgets a space whose terminals stopped, and warns about nothing when off', () => {
    const { t, terminal, tick, settings } = setup();
    const { shell, server } = terminal('spc_a', 3 * GB);
    tick();
    expect(tick()).toHaveLength(1);
    t.procs.delete(server.pid);
    t.procs.delete(shell.pid);
    expect(tick()).toEqual([]);
    terminal('spc_a', 3 * GB);
    settings.terminalWarn = { ...DEFAULT_TERMINAL_WARN, on: false };
    tick();
    expect(tick()).toEqual([]);
  });

  it('counts only terminals, not the agent or its tools', () => {
    const { t, tick } = setup();
    const agent = t.add({ ppid: SELF, name: 'claude', env: { STRUKT_SPACE_ID: 'spc_a' } });
    t.add({ ppid: agent.pid, name: 'node', env: { STRUKT_SPACE_ID: 'spc_a' }, footprint: 4 * GB });
    tick();
    expect(tick()).toEqual([]);
  });
});
