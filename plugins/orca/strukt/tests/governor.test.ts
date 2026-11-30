// Strukt's governor runtime on Orca's processes, with stand-in macOS tools: which processes are a
// workspace's (the folder they run in, or their parent's), agents found by their CLI, terminals
// protected, what it would have done with acting off, and what it signals with acting on.
// Nothing real is signaled: the tools are fake.
import { mkdtempSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assert, test } from 'orca/testing';
import type * as GovernorModule from '../src/worker/governor';
import type * as MacosModule from '../src/worker/macos';

const GB = 1024 ** 3;
const MB = 1024 ** 2;
const now = Date.now();
const proc = (pid: number, ppid: number, name: string, footprint: number, cpuNs = 0) => ({
  pid,
  ppid,
  pgid: pid,
  startMs: now - 60_000,
  stopped: false,
  name,
  footprint,
  cpuNs,
});
const LIST = [
  proc(50, 1, 'Orca', 400 * MB),
  proc(100, 50, 'zsh', 5 * MB),
  proc(101, 100, 'claude', 600 * MB),
  proc(102, 101, 'zsh', 3 * MB),
  proc(103, 102, 'node', 2.2 * GB, 1e9),
  proc(200, 50, 'zsh', 5 * MB),
  proc(201, 200, 'node', 3 * GB),
  proc(300, 1, 'Safari', 1 * GB),
];
const INFO: Record<number, { args: string[]; cwd: string | null }> = {
  100: { args: ['/bin/zsh', '-l'], cwd: '/w/ws-1' },
  101: { args: ['claude', '--mcp-config', 'x.json'], cwd: '/w/ws-1' },
  102: {
    args: ['/bin/zsh', '-c', "source ~/.zshrc && eval 'pnpm vitest run' < /dev/null"],
    cwd: '/w/ws-1/web',
  },
  // A tool run that moved to another folder keeps its parent's workspace.
  103: { args: ['node', 'vitest', 'run'], cwd: '/tmp' },
  200: { args: ['/bin/zsh', '-l'], cwd: '/w/ws-2' },
  201: { args: ['node', 'vite', 'dev'], cwd: '/w/ws-2' },
  300: { args: ['Safari'], cwd: '/' },
};

function setup(act: boolean, free: number) {
  const db = new DatabaseSync(join(mkdtempSync(join(tmpdir(), 'gov-')), 'e.db'));
  db.exec('CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
  const signals: [number, string][] = [];
  const interrupted: string[] = [];
  const total = 16 * GB;
  const mac = {
    memory: async () => ({
      total,
      free: free * total,
      inactive: 0,
      speculative: 0,
      purgeable: 0,
      swapUsed: 0,
      swapTotal: 0,
      pressure: 1,
    }),
    processes: async () => LIST,
    info: async (pids: number[]) => new Map(pids.filter((p) => INFO[p]).map((p) => [p, INFO[p]!])),
    signal: async (pid: number, sig: string) => void signals.push([pid, sig]),
  };
  return { db, signals, interrupted, mac, act, total };
}

async function governorWith(act: boolean, free: number) {
  const { Governor } = (await import('../dist/test/governor.mjs' as string)) as typeof GovernorModule;
  const env = setup(act, free);
  const g = new Governor({
    db: env.db,
    mac: env.mac as never,
    paths: () => [
      { id: 'ws-1', path: '/w/ws-1' },
      { id: 'ws-2', path: '/w/ws-2' },
    ],
    log: () => undefined,
    canon: (id) => id,
    titleOf: (id) => ({ 'ws-1': 'fix-upload', 'ws-2': 'dev-server' })[id] ?? id,
    settings: () => ({
      thresholds: {
        startAt: 0.4,
        tightBelow: 0.25,
        criticalBelow: 0.12,
        emergencyBelow: 0.06,
        emergencySwap: 0.8,
      },
      slots: { mode: 'auto', ceiling: 4, fixed: 4, lowBandwidth: false },
      pacing: true,
      freezeMinBytes: 150 * MB,
      actOnPressure: env.act,
      terminalWarn: { on: true, share: 0.1, tightShare: 0.04 },
    }),
    spaces: () => [
      { id: 'ws-1', projectId: 'p', title: 'fix-upload', status: 'working' },
      { id: 'ws-2', projectId: 'p', title: 'dev-server', status: 'waiting' },
      { id: 'ws-3', projectId: 'p', title: 'other', status: 'working' },
    ],
    turns: () => [
      { spaceId: 'ws-1', startedAt: now - 30_000 },
      { spaceId: 'ws-3', startedAt: now - 90_000 },
    ],
    interrupt: async (id) => void env.interrupted.push(id),
  });
  return { g, env };
}

test('Orca workspaces are counted the way Strukt counts spaces, and nothing acts while acting is off', async () => {
  const { g, env } = await governorWith(false, 0.1);
  await g.tick();
  await g.tick();
  const u = g.usage!;
  const ws1 = u.spaces.find((s) => s.spaceId === 'ws-1')!;
  const ws2 = u.spaces.find((s) => s.spaceId === 'ws-2')!;
  assert.ok((ws1.byKind.agent ?? 0) >= 600 * MB, 'claude is the agent');
  assert.ok((ws1.byKind.tool ?? 0) >= 2 * GB, 'vitest is a tool run under it');
  assert.ok(
    (ws2.byKind.terminal ?? 0) >= 3 * GB,
    'an Orca terminal Strukt never started counts, as a terminal',
  );
  assert.ok(!u.spaces.some((s) => s.spaceId === 'ws-300'), 'nothing outside a workspace');
  const tool = u.groups.find((x) => x.kind === 'tool')!;
  assert.match(tool.label, /vitest/);
  assert.equal(u.groups.find((x) => x.spaceId === 'ws-2')?.protected, true, 'terminals are protected');
  assert.equal(g.level, 'critical');
  assert.equal(env.signals.length, 0, 'acting off: nothing signaled');
  assert.equal(env.interrupted.length, 0);
  assert.ok(
    g.actions.some((a) => /^Would have: paused pnpm vitest run in fix-upload/.test(a.text)),
    g.actions.map((a) => a.text).join('\n'),
  );
  assert.ok(g.actions.some((a) => /^Would have: interrupted the newest turn/.test(a.text)));
  assert.equal(g.status().terminals[0]?.spaceId, 'ws-2', 'the dev server terminal is marked heavy');
  assert.equal(g.status().editorsAsleep, true, 'idle editors sleep at critical');
  assert.ok(g.timeline(30 * 60_000).length >= 1, 'samples are kept');
});

test('with acting on, the heaviest tool run is paused and the newest turn interrupted, never a terminal', async () => {
  const { g, env } = await governorWith(true, 0.1);
  await g.tick();
  await g.tick();
  const paused = env.signals
    .filter(([, s]) => s === 'SIGSTOP')
    .map(([p]) => p)
    .sort();
  assert.deepEqual(paused, [102, 103], 'the vitest run, shell and node');
  assert.ok(
    !env.signals.some(([p]) => p === 101 || p === 100 || p === 200 || p === 201 || p === 300),
    'agent, terminals and other apps untouched',
  );
  assert.deepEqual(env.interrupted, ['ws-1'], 'the newest turn of the heaviest workspace');
  g.close();
  assert.ok(env.signals.filter(([, s]) => s === 'SIGCONT').length >= 2, 'stopping resumes what it paused');
});

test('the panel and the settings use the numbers Strukt uses', async () => {
  const { readFileSync } = await import('node:fs');
  const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8');
  const runtime = read('../../../../packages/governor/src/runtime.ts');
  const hung = Number(/HUNG_AFTER_MS = (\d+) \* 60_000/.exec(runtime)?.[1]);
  assert.equal(
    Number(/export const HUNG_AFTER_MS = (\d+) \* 60_000/.exec(read('../src/ui/kit.tsx'))?.[1]),
    hung,
    'kit.tsx mirrors HUNG_AFTER_MS',
  );
  const levels = read('../../../../packages/governor/src/levels.ts');
  const manifest = JSON.parse(read('../orca-plugin.json')) as {
    contributes: { settings: { key: string; default: unknown }[] };
  };
  const def = (k: string) => manifest.contributes.settings.find((x) => x.key === k)?.default;
  for (const [key, name] of <[string, string][]>[
    ['startAt', 'startAt'],
    ['tightBelow', 'tightBelow'],
    ['criticalBelow', 'criticalBelow'],
    ['emergencyBelow', 'emergencyBelow'],
    ['swapAt', 'emergencySwap'],
  ])
    assert.equal(
      def(key),
      Math.round(Number(new RegExp(`${name}: ([\\d.]+)`).exec(levels)?.[1]) * 100),
      `${key} default matches Strukt`,
    );
  assert.equal(def('freezeMinMb'), 200);
});

test("free memory is the kernel's level when it reads, else the page count", async () => {
  const { parseMemory, freeShare } = (await import('../dist/test/macos.mjs' as string)) as typeof MacosModule;
  const vm = [
    'Mach Virtual Memory Statistics: (page size of 16384 bytes)',
    'Pages free:                               10000.',
    'Pages inactive:                           20000.',
    'Pages speculative:                         5000.',
    'Pages purgeable:                           5000.',
  ].join('\n');
  const total = String(100000 * 16384);
  const swap = 'total = 2048.00M  used = 512.00M  free = 1536.00M  (encrypted)';
  assert.equal(freeShare(parseMemory(vm, total, swap, '1', '67\n')), 0.67);
  assert.equal(freeShare(parseMemory(vm, total, swap, '1', '')), 0.4);
  assert.equal(freeShare(parseMemory(vm, total, swap, '1')), 0.4);
});
