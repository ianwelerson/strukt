import {
  createDaemonClient,
  ensureDaemon,
  errorCodeOf,
  isAlive,
  readRuntimeInfo,
  stopDaemon,
  type EnsuredDaemon,
} from '@strukt/api';
import { openDatabase, projects, repos, spaces } from '@strukt/db';
import { engineHelperBinary, newToken, struktPaths, type StruktPaths } from '@strukt/shared';
import { execFile, execFileSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

const entry = fileURLToPath(new URL('./main.ts', import.meta.url));
const fixture = fileURLToPath(new URL('../test/fixtures/start-and-exit.ts', import.meta.url));
const tsx = pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href;

function electronBinary(): string | null {
  try {
    const root = fileURLToPath(new URL('../../../package.json', import.meta.url));
    const path = createRequire(root)('electron') as unknown;
    return typeof path === 'string' && existsSync(path) ? path : null;
  } catch {
    return null;
  }
}

const homes: StruktPaths[] = [];
const clients: EnsuredDaemon[] = [];
const dirs: string[] = [];

function tempHome(config?: object): StruktPaths {
  const paths = struktPaths(mkdtempSync(join(tmpdir(), 'strukt-life-')));
  if (config) writeFileSync(paths.config, JSON.stringify(config));
  homes.push(paths);
  return paths;
}

async function start(paths: StruktPaths): Promise<EnsuredDaemon> {
  const daemon = await ensureDaemon({ home: paths.home, entry, timeoutMs: 20_000 });
  clients.push(daemon);
  return daemon;
}

async function waitFor(check: () => boolean, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 50));
  }
}

afterEach(async () => {
  for (const c of clients.splice(0)) await c.client.close();
  for (const paths of homes.splice(0)) {
    const info = readRuntimeInfo(paths);
    await stopDaemon(paths).catch(() => false);
    if (info && isAlive(info.pid)) process.kill(info.pid, 'SIGKILL');
    rmSync(paths.home, { recursive: true, force: true });
  }
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('daemon lifecycle', { timeout: 60_000 }, () => {
  it('keeps running after the process that started it quits', async () => {
    const paths = tempHome();
    const out = execFileSync(process.execPath, ['--import', tsx, fixture, paths.home, entry], {
      encoding: 'utf8',
      timeout: 30_000,
    });
    const { pid, started, parent } = JSON.parse(out) as { pid: number; started: boolean; parent: number };
    expect(started).toBe(true);
    expect(pid).not.toBe(parent);
    expect(isAlive(parent)).toBe(false);
    expect(isAlive(pid)).toBe(true);

    const again = await start(paths);
    expect(again.started).toBe(false);
    expect(again.info.pid).toBe(pid);
    expect(await again.client.api.health.query()).toMatchObject({ ok: true, pid });
  });

  it('keeps state across restarts and issues a new token each start', async () => {
    const paths = tempHome();
    const seed = openDatabase({ file: paths.db });
    seed.db.insert(repos).values({ id: 'r1', path: '/code/web' }).run();
    seed.db.insert(projects).values({ id: 'p1', repoId: 'r1', name: 'web' }).run();
    seed.close();

    const first = await start(paths);
    await first.client.api.settings.set.mutate({ key: 'queue.slots.ceiling', value: 7 });
    const brief = await first.client.api.queue.addBrief.mutate({ title: 'Dark mode', projectId: 'p1' });
    expect(await stopDaemon(paths)).toBe(true);
    expect(isAlive(first.info.pid)).toBe(false);
    expect(existsSync(paths.runtime)).toBe(false);

    const second = await start(paths);
    expect(second.started).toBe(true);
    expect(second.info.pid).not.toBe(first.info.pid);
    expect(second.info.token).not.toBe(first.info.token);
    expect((await second.client.api.settings.get.query())['queue.slots.ceiling']).toBe(7);
    expect((await second.client.api.queue.list.query()).map((q) => q.id)).toEqual([brief.id]);
    const check = openDatabase({ file: paths.db });
    const types = check.events.list({ types: ['daemon.started', 'daemon.stopped'] }).map((e) => e.type);
    check.close();
    expect(types).toEqual(['daemon.started', 'daemon.stopped', 'daemon.started']);

    // The first start's token no longer opens anything.
    const stale = createDaemonClient({ socketPath: paths.socket, token: first.info.token });
    await expect(stale.api.health.query()).rejects.toSatisfy((e) => errorCodeOf(e) === 'UNAUTHORIZED');
    await stale.close();
  });

  it('rejects calls without the token', async () => {
    const paths = tempHome();
    const { info } = await start(paths);
    for (const token of ['', newToken(), info.token.slice(0, -1)]) {
      const client = createDaemonClient({ socketPath: paths.socket, token });
      await expect(client.api.queue.list.query()).rejects.toSatisfy((e) => errorCodeOf(e) === 'UNAUTHORIZED');
      await client.close();
    }
  });

  it('protects its socket, token file and log', async () => {
    const paths = tempHome();
    const { info, client } = await start(paths);
    await client.api.health.query();
    expect(statSync(paths.home).mode & 0o777).toBe(0o700);
    expect(statSync(paths.socket).mode & 0o777).toBe(0o600);
    expect(statSync(paths.runtime).mode & 0o777).toBe(0o600);
    expect(readFileSync(paths.daemonLog, 'utf8')).not.toContain(info.token);
  });

  it('runs one instance per data folder', async () => {
    const paths = tempHome();
    const [a, b] = await Promise.all([start(paths), start(paths)]);
    expect(a.info.pid).toBe(b.info.pid);

    const second = await new Promise<number | null>((resolve) => {
      const child = execFile(process.execPath, ['--import', tsx, entry], {
        env: { ...process.env, STRUKT_HOME: paths.home },
      });
      child.on('exit', (code) => resolve(code));
    });
    expect(second).toBe(3);
    expect(await a.client.api.health.query()).toMatchObject({ pid: a.info.pid });
  });

  it('pauses working spaces after a crash', async () => {
    const paths = tempHome();
    const first = await start(paths);
    // Something was working when the daemon died.
    const db = openDatabase({ file: paths.db });
    db.db.insert(repos).values({ id: 'r1', path: '/code/web' }).run();
    db.db.insert(projects).values({ id: 'p1', repoId: 'r1', name: 'web' }).run();
    db.db
      .insert(spaces)
      .values({ id: 's1', projectId: 'p1', title: 'Fix login', branch: 'b', base: 'main', status: 'working' })
      .run();
    db.close();
    process.kill(first.info.pid, 'SIGKILL');
    await waitFor(() => !isAlive(first.info.pid));
    await first.client.close();

    const second = await start(paths);
    expect(second.started).toBe(true);
    const [space] = await second.client.api.spaces.list.query();
    expect(space).toMatchObject({ id: 's1', status: 'paused' });

    const check = openDatabase({ file: paths.db });
    const recovered = check.events.last(['daemon.recovered']);
    check.close();
    expect(recovered?.data).toMatchObject({ previousPid: first.info.pid, pausedSpaces: ['s1'] });
  });

  const electron = electronBinary();
  it.skipIf(!electron || process.platform !== 'darwin')(
    "runs under Electron's Node, as the app starts it",
    async () => {
      const paths = tempHome();
      const daemon = await ensureDaemon({ home: paths.home, entry, execPath: electron!, electron: true });
      clients.push(daemon);
      expect(daemon.started).toBe(true);
      const command = execFileSync('ps', ['-o', 'comm=', '-p', String(daemon.info.pid)], {
        encoding: 'utf8',
      });
      expect(command).toMatch(/Electron/);
      expect(await daemon.client.api.health.query()).toMatchObject({ ok: true });
    },
  );

  it.skipIf(process.platform !== 'darwin')(
    'runs as the engine helper inside the app, kept from NODE_OPTIONS (ADR 0024)',
    async () => {
      // The helper is a Node binary at its fixed place in the app; a hard link of this Node stands in.
      const app = mkdtempSync(join(tmpdir(), 'strukt-helper-'));
      dirs.push(app);
      const helper = engineHelperBinary(join(app, 'Strukt.app', 'Contents'));
      mkdirSync(dirname(helper), { recursive: true });
      try {
        linkSync(process.execPath, helper);
      } catch {
        copyFileSync(process.execPath, helper);
      }
      const paths = tempHome();
      const daemon = await ensureDaemon({
        home: paths.home,
        entry,
        execPath: helper,
        electron: false,
        // Would stop Node from starting at all if it reached the engine.
        env: { NODE_OPTIONS: '--require /nonexistent/strukt-preload.cjs', ELECTRON_RUN_AS_NODE: '1' },
        timeoutMs: 20_000,
      });
      clients.push(daemon);
      expect(daemon.started).toBe(true);
      const command = execFileSync('ps', ['-o', 'comm=', '-p', String(daemon.info.pid)], {
        encoding: 'utf8',
      });
      expect(command.trim()).toBe(helper);
      expect(await daemon.client.api.health.query()).toMatchObject({ ok: true });
    },
  );

  it('stops by itself when idle', async () => {
    // 0.02 minutes is 1.2 s.
    const paths = tempHome({ daemon: { idleShutdownMinutes: 0.02 } });
    const { info, client } = await start(paths);
    await client.close();
    await waitFor(() => !isAlive(info.pid), 15_000);
    expect(existsSync(paths.runtime)).toBe(false);
    expect(existsSync(paths.socket)).toBe(false);
    expect(existsSync(paths.lock)).toBe(false);
    const db = openDatabase({ file: paths.db });
    expect(db.events.last(['daemon.stopped'])?.data).toMatchObject({ reason: 'idle' });
    db.close();
  });
});
