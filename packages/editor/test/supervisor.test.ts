import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createLogger } from '@strukt/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { EDITOR_PIN } from '../src/pin';
import {
  createRehSupervisor,
  REH_ENV_MARKER,
  serverEnv,
  stopStaleServer,
  type RehSupervisor,
  type RehSupervisorOptions,
} from '../src/supervisor';
import { makeFakeReh } from './fake-reh';

const log = createLogger({ level: 'silent' });
const running: RehSupervisor[] = [];

afterEach(async () => {
  await Promise.all(running.splice(0).map((s) => s.stop()));
});

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const waitUntil = async (check: () => boolean, ms = 5_000) => {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error('condition not met in time');
    await new Promise((r) => setTimeout(r, 20));
  }
};

function setup(mode = 'ok', extra: Partial<RehSupervisorOptions> = {}) {
  const root = mkdtempSync(join(tmpdir(), 'strukt-reh-'));
  const dir = makeFakeReh(join(root, 'reh'), { version: EDITOR_PIN.reh.version, commit: EDITOR_PIN.commit });
  const supervisor = createRehSupervisor({
    root,
    log,
    install: async () => ({ dir }),
    env: { PATH: process.env.PATH, FAKE_REH_MODE: mode, NODE_OPTIONS: '--inspect', GITHUB_TOKEN: 'x' },
    startTimeoutMs: 3_000,
    healthIntervalMs: 50,
    ...extra,
  });
  running.push(supervisor);
  return { root, dir, supervisor };
}

describe('installing extensions', () => {
  it("uses the server's CLI with its extensions folder, one batch at a time", async () => {
    const { root, supervisor } = setup();
    expect(supervisor.installedExtensions()).toEqual([]);
    expect(supervisor.status().extensionsRevision).toBe(0);
    const [first, second] = await Promise.all([
      supervisor.installExtensions(['Dbaeumer.vscode-eslint', 'some.missing-one']),
      supervisor.installExtensions(['esbenp.prettier-vscode']),
    ]);
    expect(first).toEqual({
      installed: ['dbaeumer.vscode-eslint'],
      failed: [{ id: 'some.missing-one', reason: 'Not on Open VSX.' }],
    });
    expect(second.installed).toEqual(['esbenp.prettier-vscode']);
    expect(supervisor.installedExtensions()).toEqual(['dbaeumer.vscode-eslint', 'esbenp.prettier-vscode']);
    expect(existsSync(join(root, 'extensions', 'dbaeumer.vscode-eslint-1.0.0-universal'))).toBe(true);
    // Each install that added one counts: frames opened before it load again.
    expect(supervisor.status().extensionsRevision).toBe(2);
    // Installing doesn't start the server.
    expect(supervisor.status().state).toBe('stopped');
    // One already here isn't installed again, and progress clears when it ends.
    const again = supervisor.installExtensions(['dbaeumer.vscode-eslint', 'esbenp.prettier-vscode']);
    expect(await again).toEqual({
      installed: ['dbaeumer.vscode-eslint', 'esbenp.prettier-vscode'],
      failed: [],
    });
    expect(supervisor.status().extensions).toBeNull();
    // Nothing new: frames have everything already.
    expect(supervisor.status().extensionsRevision).toBe(2);
  });
});

describe('REH supervisor', () => {
  it('starts the server on loopback with a fresh token and checks its version', async () => {
    const { root, dir, supervisor } = setup();
    const [a, b] = await Promise.all([supervisor.start(), supervisor.start()]);
    expect(a).toBe(b);
    expect(a.remoteAuthority).toBe(`127.0.0.1:${a.port}`);
    expect(a.commit).toBe(EDITOR_PIN.commit);
    expect(a.connectionToken).toMatch(/^[0-9a-f]{64}$/);
    expect(supervisor.status()).toMatchObject({ state: 'running', port: a.port, lastError: null });

    const { argv, env } = JSON.parse(readFileSync(join(dir, 'last-args.json'), 'utf8'));
    expect(argv).toEqual(
      expect.arrayContaining([
        '--host=127.0.0.1',
        `--port=${a.port}`,
        '--accept-server-license-terms',
        '--telemetry-level=off',
        // A sleeping frame's extension host is freed after 30 s, not VS Code's 3 hours.
        '--reconnection-grace-time=30',
      ]),
    );
    expect(a.generation).toBe(1);
    expect(supervisor.status().generation).toBe(1);
    expect(argv.join(' ')).not.toContain(a.connectionToken);
    expect(env.NODE_OPTIONS).toBeUndefined();
    expect(env.GITHUB_TOKEN).toBeUndefined();
    expect(env[REH_ENV_MARKER]).toBe('reh');
    // The token is passed in a file only the user can read.
    expect(statSync(join(root, 'run', 'reh-token')).mode & 0o777).toBe(0o600);
    expect(statSync(join(root, 'run')).mode & 0o777).toBe(0o700);

    const res = await fetch(`http://127.0.0.1:${a.port}/x?tkn=${a.connectionToken}`);
    expect(res.status).toBe(200);
    expect(await supervisor.start()).toBe(a);
  });

  it('stops the server', async () => {
    const { root, supervisor } = setup();
    const { pid } = await supervisor.start();
    expect(readFileSync(join(root, 'run', 'reh.pid'), 'utf8')).toBe(String(pid));
    await supervisor.stop();
    await waitUntil(() => !alive(pid));
    expect(supervisor.status().state).toBe('stopped');
    expect(supervisor.connection()).toBeNull();
    expect(existsSync(join(root, 'run', 'reh.pid'))).toBe(false);
    expect(existsSync(join(root, 'run', 'reh-token'))).toBe(false);
  });

  it('refuses a server whose commit does not match the workbench', async () => {
    const { supervisor } = setup('wrong-commit');
    await expect(supervisor.start()).rejects.toThrow("doesn't match the workbench");
    expect(supervisor.status()).toMatchObject({
      state: 'failed',
      lastError: expect.stringContaining('match'),
    });
  });

  it('tells the server its port and waits for /version, not for a log line', async () => {
    const { dir, supervisor } = setup('quiet');
    const conn = await supervisor.start();
    const { argv } = JSON.parse(readFileSync(join(dir, 'last-args.json'), 'utf8')) as { argv: string[] };
    expect(argv).toContain(`--port=${conn.port}`);
    expect(conn.port).toBeGreaterThan(0);
    expect(conn.commit).toBe(EDITOR_PIN.commit);
  });

  it('falls back to the port the log names when the server listens elsewhere', async () => {
    const { dir, supervisor } = setup('other-port', { pickPort: async () => 1 });
    const conn = await supervisor.start();
    const { argv } = JSON.parse(readFileSync(join(dir, 'last-args.json'), 'utf8')) as { argv: string[] };
    expect(argv).toContain('--port=1');
    expect(conn.port).not.toBe(1);
    expect(conn.commit).toBe(EDITOR_PIN.commit);
  });

  it('gives up when the server never starts listening', async () => {
    const { supervisor } = setup('never-listen', { startTimeoutMs: 300 });
    await expect(supervisor.start()).rejects.toThrow('did not start in time');
    expect(supervisor.status().state).toBe('failed');
  });

  it('restarts a server that stops, then gives up after too many restarts', async () => {
    const { supervisor } = setup('crash-after', { maxRestarts: 2 });
    const first = await supervisor.start();
    await waitUntil(() => supervisor.status().state === 'failed', 8_000);
    expect(supervisor.status()).toMatchObject({
      restarts: 2,
      lastError: expect.stringContaining("won't restart"),
    });
    expect(alive(first.pid)).toBe(false);
  });

  it('restarts a server that fails its health checks', async () => {
    let calls = 0;
    const { supervisor } = setup('ok', {
      healthFailures: 2,
      fetchVersion: async () => (++calls <= 1 || calls > 3 ? EDITOR_PIN.commit : 'nope'),
    });
    const first = await supervisor.start();
    await waitUntil(() => {
      const c = supervisor.connection();
      return c !== null && c.pid !== first.pid;
    });
    expect(supervisor.status()).toMatchObject({ state: 'running', restarts: 1 });
    // A restarted server is a new generation: open frames reconnect to its new port and token.
    expect(supervisor.connection()!.generation).toBe(first.generation + 1);
    expect(supervisor.status().generation).toBe(first.generation + 1);
    await waitUntil(() => !alive(first.pid));
  });

  it('stops the server when no editor has been open for a while', async () => {
    const { supervisor } = setup('ok', { idleStopMs: 300, idleCheckMs: 20 });
    const { pid } = await supervisor.start();
    // While an editor is open the app touches the server, so it stays.
    const end = Date.now() + 600;
    while (Date.now() < end) {
      supervisor.touch();
      await new Promise((r) => setTimeout(r, 50));
    }
    expect(supervisor.status().state).toBe('running');
    await waitUntil(() => supervisor.status().state === 'stopped', 3_000);
    await waitUntil(() => !alive(pid));
    expect(supervisor.status()).toMatchObject({ stoppedBecause: 'idle', generation: 0 });
    // Opening an editor again starts a new server.
    const next = await supervisor.start();
    expect(next.generation).toBe(2);
    expect(supervisor.status().stoppedBecause).toBeNull();
  });

  it('installs ahead of the first editor and says how far it is', async () => {
    let release: () => void = () => {};
    const requirement = new Promise<void>((r) => (release = r));
    const root = mkdtempSync(join(tmpdir(), 'strukt-reh-'));
    const dir = makeFakeReh(join(root, 'reh'), {
      version: EDITOR_PIN.reh.version,
      commit: EDITOR_PIN.commit,
    });
    const installs: (string | undefined)[] = [];
    const supervisor = createRehSupervisor({
      root,
      log,
      archive: '/bundled/reh.tar.gz',
      install: async (o) => {
        installs.push(o.archive);
        o.onProgress?.('installing', null);
        await requirement;
        return { dir };
      },
      env: { PATH: process.env.PATH },
      startTimeoutMs: 3_000,
    });
    running.push(supervisor);
    const prepared = supervisor.prepare();
    await waitUntil(() => supervisor.status().install !== null);
    expect(supervisor.status().install).toEqual({ phase: 'installing', percent: null });
    // Opening an editor meanwhile waits for the same install.
    const started = supervisor.start();
    release();
    await prepared;
    await started;
    expect(installs).toEqual(['/bundled/reh.tar.gz']);
    expect(supervisor.status()).toMatchObject({ state: 'running', install: null });
  });

  it('installs from a tarball you put in its archives folder, or says where to put one', async () => {
    const root = mkdtempSync(join(tmpdir(), 'strukt-reh-'));
    const seen: { archive?: string; manualDir?: string }[] = [];
    const supervisor = createRehSupervisor({
      root,
      log,
      install: async (o) => {
        seen.push({
          ...(o.archive ? { archive: o.archive } : {}),
          ...(o.manualDir ? { manualDir: o.manualDir } : {}),
        });
        return { dir: root };
      },
    });
    const name = EDITOR_PIN.reh.builds[process.arch === 'x64' ? 'x64' : 'arm64'].url.split('/').pop()!;
    mkdirSync(join(root, 'archives'));
    writeFileSync(join(root, 'archives', name), 'tarball');
    await supervisor.prepare();
    expect(seen[0]).toEqual({ archive: join(root, 'archives', name) });
  });

  it('waits for your terminals before the idle stop', async () => {
    let terminals = true;
    const seen: number[] = [];
    const { supervisor } = setup('ok', {
      idleStopMs: 100,
      idleCheckMs: 20,
      holdIdle: (pid) => {
        seen.push(pid);
        return terminals;
      },
    });
    const { pid } = await supervisor.start();
    await new Promise((r) => setTimeout(r, 400));
    expect(supervisor.status().state).toBe('running');
    expect(seen).toContain(pid);
    terminals = false;
    await waitUntil(() => supervisor.status().stoppedBecause === 'idle', 3_000);
    expect(supervisor.status().state).toBe('stopped');
  });

  it('never stops on its own when the idle stop is off', async () => {
    const { supervisor } = setup('ok', { idleStopMs: 0 });
    await supervisor.start();
    await new Promise((r) => setTimeout(r, 200));
    expect(supervisor.status().state).toBe('running');
  });
});

describe('server environment', () => {
  it('drops Node flags, VS Code session variables and secrets', () => {
    const env = serverEnv({
      PATH: '/bin',
      HOME: '/Users/me',
      NODE_OPTIONS: '--require x',
      ELECTRON_RUN_AS_NODE: '1',
      VSCODE_IPC_HOOK_CLI: '/tmp/x',
      STRUKT_HOME: '/x',
      ANTHROPIC_API_KEY: 'k',
      LINEAR_TOKEN: 't',
    });
    expect(env).toEqual({ PATH: '/bin', HOME: '/Users/me', [REH_ENV_MARKER]: 'reh' });
  });
});

describe('stale servers', () => {
  it('stops a server a crashed daemon left behind, and nothing else', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'strukt-stale-'));
    mkdirSync(dir, { recursive: true });
    const pidFile = join(dir, 'reh.pid');
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
      detached: true,
      stdio: 'ignore',
    });
    writeFileSync(pidFile, String(child.pid));
    expect(stopStaleServer(pidFile, () => false)).toBe(false);
    expect(alive(child.pid!)).toBe(true);
    writeFileSync(pidFile, String(child.pid));
    expect(stopStaleServer(pidFile, (pid) => pid === child.pid)).toBe(true);
    await waitUntil(() => child.exitCode !== null || child.signalCode !== null);
    expect(existsSync(pidFile)).toBe(false);
    expect(stopStaleServer(pidFile, () => true)).toBe(false);
  });
});
