import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FakeProcesses, MB, SELF } from '@strukt/governor';
import { spaceTerminalEnv } from '@strukt/core';
import { afterEach, describe, expect, it } from 'vitest';
import { lsofCwd, serverHasTerminals, spaceTerminals, stopSpaceTerminals } from './terminals';

/**
 * The editor server, its terminal host and a shell per space, as on a real Mac: the shells are
 * macOS's own zsh, whose environment can't be read, so only their folders say whose they are.
 */
function editorWithTerminals() {
  const t = new FakeProcesses();
  const reh = t.add({ ppid: SELF, name: 'node', env: { STRUKT_PROCESS: 'reh' } });
  const ptyHost = t.add({
    ppid: reh.pid,
    name: 'node',
    env: { STRUKT_PROCESS: 'reh' },
    args: ['node', 'server-main.js', '--type=ptyHost'],
  });
  const a = spaceTerminalEnv({ id: 'spc_a', portStart: 40010 });
  const shellA = t.add({ ppid: ptyHost.pid, name: 'zsh' });
  const devServer = t.add({ ppid: shellA.pid, name: 'node', env: a, footprint: 300 * MB });
  const shellA2 = t.add({ ppid: ptyHost.pid, name: 'zsh' });
  const shellB = t.add({ ppid: ptyHost.pid, name: 'zsh' });
  const folders = new Map([
    [shellA.pid, '/spaces/elsewhere'],
    [shellA2.pid, '/spaces/a/src'],
    [shellB.pid, '/spaces/ab'],
  ]);
  const cwd = (pids: number[]) =>
    Promise.resolve(new Map(pids.flatMap((p) => (folders.has(p) ? [[p, folders.get(p)!]] : []))));
  return { t, reh, shellA, shellA2, devServer, shellB, cwd };
}

describe("a space's terminals", () => {
  it('finds a space’s shells by their folder or what they run', async () => {
    const { t, reh, shellA, shellA2, devServer, cwd } = editorWithTerminals();
    const deps = { source: t, selfPid: SELF, cwd };
    const found = await spaceTerminals('spc_a', '/spaces/a', deps);
    // The first shell moved out of the folder but runs the space's dev server.
    expect(found.map((g) => g.map((p) => p.pid))).toEqual([[shellA.pid, devServer.pid], [shellA2.pid]]);
    // Without the folder, only the marker counts.
    expect((await spaceTerminals('spc_a', null, deps)).map((g) => g[0]!.pid)).toEqual([shellA.pid]);
    expect(serverHasTerminals(reh.pid, deps)).toBe(true);
    expect(serverHasTerminals(SELF + 9_999, deps)).toBe(false);
  });

  it('keeps the editor server up only while a terminal runs on it', () => {
    const { t, reh, shellA, shellA2, shellB } = editorWithTerminals();
    for (const s of [shellA, shellA2, shellB]) t.remove(s.pid);
    // The dev server the terminal started went to launchd: no longer the server's.
    expect(serverHasTerminals(reh.pid, { source: t, selfPid: SELF })).toBe(false);
  });

  it('hangs up a space’s terminals and kills what is left after the grace time', async () => {
    const { t, shellA, shellA2, devServer, shellB, cwd } = editorWithTerminals();
    // The shells end on their hang-up; the dev server ignores it.
    const signal = (pid: number, sig: NodeJS.Signals) => {
      t.signal(pid, sig);
      if (sig === 'SIGHUP' && pid !== devServer.pid) t.remove(pid);
    };
    const deps = { source: t, selfPid: SELF, signal, cwd, graceMs: 150 };
    expect(await stopSpaceTerminals('spc_a', '/spaces/a', deps)).toBe(2);
    expect(t.signals).toEqual([
      { pid: shellA.pid, signal: 'SIGHUP' },
      { pid: devServer.pid, signal: 'SIGHUP' },
      { pid: shellA2.pid, signal: 'SIGHUP' },
      { pid: devServer.pid, signal: 'SIGKILL' },
    ]);
    expect(t.procs.has(devServer.pid)).toBe(false);
    // Another space's terminal is left alone, though its folder starts with the same letters.
    expect(t.procs.has(shellB.pid)).toBe(true);
    expect(await stopSpaceTerminals('spc_none', '/spaces/none', deps)).toBe(0);
  });
});

const children: ChildProcess[] = [];
const dirs: string[] = [];
afterEach(() => {
  for (const c of children.splice(0)) c.kill('SIGKILL');
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe.runIf(process.platform === 'darwin')('a real terminal', () => {
  it('runs zsh in a pty with the space’s env and stops with the space', async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'strukt-terminal-')));
    dirs.push(dir);
    const spaceId = `spc_term_${process.pid}`;
    const env = spaceTerminalEnv({ id: spaceId, portStart: 40120 });
    // This test plays the terminal host: a node process with its flag and the editor server's
    // marker, starting zsh in a pty (`script` makes one) in the space's folder with the space's
    // environment, the way the editor server's host does.
    const out = join(dir, 'env.txt');
    const host = spawn(
      process.execPath,
      [
        '-e',
        `const { spawn } = require('child_process');
         spawn('/usr/bin/script', ['-q', '/dev/null', '/bin/zsh', '-c',
           'echo "$PORT $STRUKT_PROCESS $STRUKT_SPACE_ID $(tty)" > env.txt; sleep 60'],
           { stdio: 'ignore', env: { ...process.env, ...${JSON.stringify(env)} } });
         setInterval(() => {}, 1000);`,
        '--',
        '--type=ptyHost',
      ],
      { cwd: dir, env: { ...process.env, STRUKT_PROCESS: 'reh' }, stdio: 'ignore' },
    );
    children.push(host);
    for (let i = 0; i < 60 && !existsSync(out); i++) await new Promise((r) => setTimeout(r, 50));
    const [port, marker, space, tty] = readFileSync(out, 'utf8').trim().split(' ');
    expect([port, marker, space]).toEqual(['40120', 'terminal', spaceId]);
    expect(tty).toMatch(/^\/dev\/ttys\d+$/);
    expect(serverHasTerminals(host.pid!)).toBe(true);

    const found = await spaceTerminals(spaceId, dir);
    expect(found).toHaveLength(1);
    // The pty's program and what runs in it (zsh hands its last command the process).
    expect(found[0]!.map((p) => p.name)).toEqual(['script', 'sleep']);
    const cwd = await lsofCwd([found[0]![0]!.pid]);
    expect(cwd.get(found[0]![0]!.pid)).toBe(dir);

    expect(await stopSpaceTerminals(spaceId, dir, { graceMs: 1_000 })).toBe(1);
    await new Promise((r) => setTimeout(r, 200));
    expect(await spaceTerminals(spaceId, dir)).toEqual([]);
    expect(serverHasTerminals(host.pid!)).toBe(false);
  }, 20_000);
});
