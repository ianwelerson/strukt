import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TerminalChunk } from '@strukt/api';
import { createLogger } from '@strukt/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createPtyManager, loadNodePty, terminalControl, terminalEnv, type PtyManager } from './pty';

const log = createLogger({ level: 'silent' });
const mac = process.platform === 'darwin';

let dir: string;
let ptys: PtyManager;

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'strukt-pty-')));
});
afterEach(async () => {
  await ptys?.closeAll();
  rmSync(dir, { recursive: true, force: true });
});

const env = (extra: Record<string, string> = {}) =>
  terminalEnv(process.env, null, {
    STRUKT_SPACE_ID: 'spc_1',
    STRUKT_PROCESS: 'terminal',
    PORT: '41000',
    ...extra,
  });

/** Collects a terminal's output until `test` passes. */
function until(manager: PtyManager, id: string, test: (out: string) => boolean, ms = 8000): Promise<string> {
  return new Promise((resolve, reject) => {
    let out = '';
    const timer = setTimeout(() => {
      stop();
      reject(new Error(`timed out; output so far:\n${out}`));
    }, ms);
    const stop = manager.attach(id, 0, (chunk) => {
      if ('data' in chunk) out = out.slice(0, chunk.offset) + chunk.data;
      if (test(out)) {
        clearTimeout(timer);
        setImmediate(() => stop());
        resolve(out);
      }
    });
  });
}

describe("a terminal's environment", () => {
  it("starts from yours and the space's, without the engine's own", () => {
    const out = terminalEnv(
      { PATH: '/usr/bin', ELECTRON_RUN_AS_NODE: '1', NODE_OPTIONS: '--x', HOME: '/Users/me', PWD: '/' },
      { PATH: '/opt/homebrew/bin:/usr/bin', NVM_DIR: '/Users/me/.nvm' },
      { STRUKT_SPACE_ID: 'spc_1', PORT: '41000' },
    );
    expect(out).toMatchObject({
      PATH: '/opt/homebrew/bin:/usr/bin',
      NVM_DIR: '/Users/me/.nvm',
      HOME: '/Users/me',
      PORT: '41000',
      STRUKT_SPACE_ID: 'spc_1',
      TERM: 'xterm-256color',
      COLORTERM: 'truecolor',
      TERM_PROGRAM: 'Strukt',
    });
    expect(out.ELECTRON_RUN_AS_NODE).toBeUndefined();
    expect(out.NODE_OPTIONS).toBeUndefined();
    expect(out.PWD).toBeUndefined();
  });
});

describe.runIf(mac)('terminals the engine runs (ADR 0064)', () => {
  beforeEach(() => {
    ptys = createPtyManager({ log, spawn: loadNodePty(), shell: () => '/bin/zsh', graceMs: 1000 });
  });

  it("runs your shell in the space's folder with its port, and says what runs in it", async () => {
    const t = ptys.open('spc_1', { cwd: dir, env: env({ ZDOTDIR: dir }), cols: 80, rows: 24 });
    expect(t).toMatchObject({ spaceId: 'spc_1', title: 'zsh', running: null });
    expect(ptys.list('spc_1').map((x) => x.id)).toEqual([t.id]);
    expect(ptys.list('spc_2')).toEqual([]);
    expect(ptys.tagged().get(t.pid)).toEqual({ space: 'spc_1', process: 'terminal' });

    ptys.write(t.id, 'echo "at=$PWD port=$PORT space=$STRUKT_SPACE_ID"\r');
    const out = await until(ptys, t.id, (o) => o.includes(`at=${dir} port=41000 space=spc_1`));
    expect(out).toContain('port=41000');

    // A program in the foreground is what Close asks about.
    ptys.write(t.id, 'sleep 30\r');
    await expect.poll(() => ptys.get(t.id)?.running, { timeout: 5000 }).toBe('sleep');
    ptys.write(t.id, '\x03');
    await expect.poll(() => ptys.get(t.id)?.running, { timeout: 5000 }).toBeNull();
  });

  it('replays what it printed to a window that attaches later, from where it left off', async () => {
    const t = ptys.open('spc_1', { cwd: dir, env: env({ ZDOTDIR: dir }), cols: 80, rows: 24 });
    ptys.write(t.id, 'echo first-$((40+2))\r');
    const first = await until(ptys, t.id, (o) => o.includes('first-42'));
    const later: TerminalChunk[] = [];
    const stop = ptys.attach(t.id, first.length, (c) => later.push(c));
    ptys.write(t.id, 'echo second-line\r');
    await expect
      .poll(() => later.map((c) => ('data' in c ? c.data : '')).join(''), { timeout: 5000 })
      .toContain('second-line');
    expect(later.map((c) => ('data' in c ? c.data : '')).join('')).not.toContain('first-42');
    stop();
  });

  it('closing stops what runs in it, and a shell that exits leaves the list', async () => {
    const t = ptys.open('spc_1', { cwd: dir, env: env({ ZDOTDIR: dir }), cols: 80, rows: 24 });
    ptys.write(t.id, 'sleep 60\r');
    await expect.poll(() => ptys.get(t.id)?.running, { timeout: 5000 }).toBe('sleep');
    await ptys.close(t.id);
    expect(ptys.get(t.id)).toBeNull();
    expect(ptys.tagged().size).toBe(0);

    const u = ptys.open('spc_1', { cwd: dir, env: env({ ZDOTDIR: dir }), cols: 80, rows: 24 });
    const ended = new Promise<TerminalChunk>((resolve) =>
      ptys.attach(u.id, 0, (c) => {
        if ('exit' in c) resolve(c);
      }),
    );
    ptys.write(u.id, 'exit\r');
    expect(await ended).toHaveProperty('exit');
    expect(ptys.list('spc_1')).toEqual([]);
  });

  it('Stop terminals closes every terminal of the space, and only that space', async () => {
    const a = ptys.open('spc_1', { cwd: dir, env: env({ ZDOTDIR: dir }), cols: 80, rows: 24 });
    ptys.open('spc_1', { cwd: dir, env: env({ ZDOTDIR: dir }), cols: 80, rows: 24 });
    const other = ptys.open('spc_2', { cwd: dir, env: env({ ZDOTDIR: dir }), cols: 80, rows: 24 });
    const control = terminalControl(ptys, async () => 1);
    expect(await control.stop('spc_1', dir)).toBe(3);
    expect(ptys.get(a.id)).toBeNull();
    expect(ptys.list('spc_2').map((x) => x.id)).toEqual([other.id]);
  });

  it('runs a program in place of the shell, under its own title', async () => {
    const t = ptys.open('spc_1', {
      cwd: dir,
      env: env(),
      cols: 80,
      rows: 24,
      command: ['/bin/sh', '-c', 'echo taken-over; sleep 30'],
      title: 'Claude session',
    });
    expect(t.title).toBe('Claude session');
    await until(ptys, t.id, (o) => o.includes('taken-over'));
  });
});
