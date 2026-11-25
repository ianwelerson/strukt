import { openDatabase } from '@strukt/db';
import { describe, expect, it } from 'vitest';
import { Accounting, createSampleStore, DetailsCache, scanProcesses, shellCommand, stillOurs } from '../src';
import { FakeProcesses, MB, SELF, spaceWithTool } from '../src/simulator';

describe('process groups', () => {
  it('reads the command Claude Code runs through its shell', () => {
    expect(shellCommand(['/bin/zsh', '-c', '-l', "source x && eval 'pnpm test --run' < /dev/null"])).toBe(
      'pnpm test --run',
    );
    expect(shellCommand(['/bin/sh', '-c', 'npm run dev'])).toBe('npm run dev');
    expect(shellCommand(['node', 'x.js'])).toBeUndefined();
  });

  it('groups each space: the agent, its tool runs, servers, helpers and strays', () => {
    const t = new FakeProcesses();
    const a = spaceWithTool(t, 'spc_a');
    const env = { STRUKT_SPACE_ID: 'spc_a' };
    // A dev server the agent started, an MCP server (not a shell) and a stray whose agent died.
    const devShell = t.add({
      ppid: a.agent.pid,
      name: 'zsh',
      env,
      args: ['zsh', '-c', "eval 'npm run dev'"],
    });
    t.add({ ppid: devShell.pid, name: 'node', env, footprint: 200 * MB, args: ['node', 'vite'] });
    t.add({ ppid: a.agent.pid, name: 'node', env, args: ['node', 'mcp-server-files'] });
    t.add({ ppid: 1, name: 'node', env: { STRUKT_SPACE_ID: 'spc_b' }, args: ['node', 'leftover.js'] });
    // The editor server (with an extension host), a terminal, and a process that isn't ours.
    const reh = t.add({ ppid: SELF, name: 'node', env: { STRUKT_PROCESS: 'reh' }, footprint: 90 * MB });
    t.add({ ppid: reh.pid, name: 'node', env: { STRUKT_PROCESS: 'reh' }, footprint: 150 * MB });
    t.add({ ppid: 1, name: 'zsh', env: { STRUKT_PROCESS: 'terminal', STRUKT_SPACE_ID: 'spc_a' } });
    t.add({ ppid: 1, name: 'Safari', footprint: 900 * MB });

    const snap = scanProcesses(t, SELF, 10);
    const kinds = snap.groups.map((g) => [g.kind, g.spaceId, g.protected]);
    expect(kinds).toEqual(
      expect.arrayContaining([
        ['strukt', null, true],
        ['editor', null, true],
        ['terminal', 'spc_a', true],
        ['agent', 'spc_a', true],
        ['tool', 'spc_a', false],
        ['server', 'spc_a', false],
        ['helper', 'spc_a', true],
        ['stray', 'spc_b', false],
      ]),
    );
    expect(snap.groups).toHaveLength(8);
    const tool = snap.groups.find((g) => g.kind === 'tool')!;
    expect(tool.label).toBe('pnpm vitest run');
    expect(tool.processes.map((p) => p.pid).sort()).toEqual([a.shell.pid, a.heavy.pid].sort());
    expect(tool.bytes).toBe(604 * MB);
    expect(snap.groups.find((g) => g.kind === 'editor')!.bytes).toBe(240 * MB);
    // Nothing from other apps is ever in a group.
    expect(snap.groups.flatMap((g) => g.processes).some((p) => p.name === 'Safari')).toBe(false);
  });

  it("counts the editor's terminals toward their space, apart from the editor server", () => {
    const t = new FakeProcesses();
    const reh = t.add({ ppid: SELF, name: 'node', env: { STRUKT_PROCESS: 'reh' }, footprint: 90 * MB });
    const ptyHost = t.add({
      ppid: reh.pid,
      name: 'node',
      env: { STRUKT_PROCESS: 'reh' },
      footprint: 30 * MB,
    });
    const term = { STRUKT_PROCESS: 'terminal', STRUKT_SPACE_ID: 'spc_a' };
    const shell = t.add({ ppid: ptyHost.pid, name: 'zsh', env: term, footprint: 5 * MB });
    t.add({ ppid: shell.pid, name: 'node', env: term, footprint: 300 * MB, args: ['node', 'vite'] });
    t.add({ ppid: ptyHost.pid, name: 'zsh', env: { ...term, STRUKT_SPACE_ID: 'spc_b' }, footprint: 5 * MB });
    const snap = scanProcesses(t, SELF, 10);
    const terminals = snap.groups.filter((g) => g.kind === 'terminal');
    expect(terminals.map((g) => [g.spaceId, g.bytes, g.protected])).toEqual([
      ['spc_a', 305 * MB, true],
      ['spc_b', 5 * MB, true],
    ]);
    expect(terminals[0]!.label).toBe('Terminal');
    expect(snap.groups.find((g) => g.kind === 'editor')!.bytes).toBe(120 * MB);
  });

  it("counts the engine's own terminals by pid, though macOS hides the shell's markers (ADR 0064)", () => {
    const t = new FakeProcesses();
    // The engine's shell: a child of the engine, its environment unreadable (/bin/zsh).
    const shell = t.add({ ppid: SELF, name: 'zsh', env: {}, footprint: 5 * MB });
    t.add({
      ppid: shell.pid,
      name: 'node',
      env: { STRUKT_PROCESS: 'terminal', STRUKT_SPACE_ID: 'spc_a' },
      footprint: 300 * MB,
      args: ['node', 'vite'],
    });
    const tagged = new Map([[shell.pid, { space: 'spc_a', process: 'terminal' }]]);
    const snap = scanProcesses(t, SELF, 10, undefined, tagged);
    const terminals = snap.groups.filter((g) => g.kind === 'terminal');
    expect(terminals.map((g) => [g.spaceId, g.bytes, g.protected, g.rootPid])).toEqual([
      ['spc_a', 305 * MB, true, shell.pid],
    ]);
    // Not mistaken for the space's agent.
    expect(snap.groups.some((g) => g.kind === 'agent')).toBe(false);
  });

  it('looks at each process once while it lives', () => {
    const t = new FakeProcesses();
    spaceWithTool(t, 'spc_a');
    let calls = 0;
    const counting = { list: () => t.list(), details: (pid: number) => (calls++, t.details(pid)) };
    const cache = new DetailsCache(counting);
    scanProcesses(counting, SELF, 1, cache);
    const first = calls;
    scanProcesses(counting, SELF, 2, cache);
    expect(calls).toBe(first);
  });

  it('only calls a process ours while it is the same process with the same marker', () => {
    const t = new FakeProcesses();
    const { heavy } = spaceWithTool(t, 'spc_a');
    const current = () => new Map(t.list().map((p) => [p.pid, p]));
    expect(stillOurs(t, heavy, 'spc_a', current())).toBe(true);
    expect(stillOurs(t, heavy, 'spc_other', current())).toBe(false);
    expect(stillOurs(t, { pid: heavy.pid, startMs: heavy.startMs + 5 }, 'spc_a', current())).toBe(false);
    t.procs.get(heavy.pid)!.env.STRUKT_PROCESS = 'terminal';
    expect(stillOurs(t, heavy, 'spc_a', current())).toBe(false);
    t.remove(heavy.pid);
    expect(stillOurs(t, heavy, 'spc_a', current())).toBe(false);
  });
});

describe('accounting', () => {
  it('sums memory per space and turns CPU time into percent', () => {
    const t = new FakeProcesses();
    const a = spaceWithTool(t, 'spc_a');
    spaceWithTool(t, 'spc_b', 'pnpm build', 100 * MB);
    const acc = new Accounting();
    const first = acc.sample(scanProcesses(t, SELF, 1000));
    expect(first.spaces.map((s) => s.spaceId)).toEqual(['spc_a', 'spc_b']);
    expect(first.spaces[0]!.byKind).toEqual({ agent: 300 * MB, tool: 604 * MB });
    expect(first.groups.every((g) => g.cpu === 0)).toBe(true);
    t.procs.get(a.heavy.pid)!.cpuNs += 4_000_000_000; // 4 s of CPU in 5 s
    const second = acc.sample(scanProcesses(t, SELF, 6000));
    expect(second.groups.find((g) => g.kind === 'tool' && g.spaceId === 'spc_a')!.cpu).toBe(80);
    expect(second.spaces[0]!.cpu).toBe(80);
    expect(second.struktBytes).toBe(120 * MB);
    expect(second.spaceBytes).toBe(second.spaces.reduce((n, s) => n + s.bytes, 0));
  });
});

describe('sample store', () => {
  it('keeps samples, averages them into a timeline and prunes after a day', () => {
    const database = openDatabase({ file: ':memory:' });
    const store = createSampleStore(database);
    const t = new FakeProcesses();
    spaceWithTool(t, 'spc_a');
    const acc = new Accounting();
    const day = 24 * 60 * 60_000;
    for (let i = 0; i < 12; i++) {
      const at = 10 * day + i * 5000;
      store.record(
        {
          at,
          free: i < 6 ? 0.5 : 0.2,
          swap: 0.1,
          pressure: 1,
          level: i < 6 ? 'ok' : 'tight',
          spaceBytes: 1,
          struktBytes: 2,
        },
        acc.sample(scanProcesses(t, SELF, at)),
      );
    }
    const now = 10 * day + 60_000;
    const line = store.timeline(now, 60_000, 2);
    expect(line).toHaveLength(2);
    expect(line[0]!.free).toBeCloseTo(0.5);
    expect(line[1]).toMatchObject({ level: 'tight' });
    expect(store.spaceTimeline(now, 60_000, 'spc_a', 1)[0]!.bytes).toBe(904 * MB);
    expect(store.prune(now + day)).toBe(24);
    expect(store.timeline(now + day, day)).toEqual([]);
    database.close();
  });
});
