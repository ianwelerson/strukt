import { newToken, struktPaths, type StruktPaths } from '@strukt/shared';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { writeRuntimeInfo } from './runtime';
import { connectionLost, ensureDaemon, probeDaemon } from './start';

const homes: string[] = [];
const servers: Server[] = [];
afterEach(async () => {
  for (const s of servers.splice(0)) await new Promise((r) => s.close(r));
  for (const h of homes.splice(0)) rmSync(h, { recursive: true, force: true });
});

function tempHome(): StruktPaths {
  const home = mkdtempSync(join(tmpdir(), 'sp-'));
  homes.push(home);
  return struktPaths(home);
}

/**
 * A daemon on the socket that answers health after `delay.ms` (the tRPC batch format), as a busy
 * daemon would. Its runtime file names this live process.
 */
async function fakeDaemon(paths: StruktPaths, delay: { ms: number }) {
  const token = newToken();
  const server = createServer((req, res) => {
    setTimeout(() => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify([{ result: { data: { ok: true, pid: process.pid } } }]));
    }, delay.ms);
  });
  servers.push(server);
  await new Promise<void>((r) => server.listen(paths.socket, r));
  writeRuntimeInfo(paths, {
    pid: process.pid,
    socket: paths.socket,
    token,
    version: 'test',
    startedAt: Date.now(),
  });
}

/** An entry that leaves a mark if anything starts it. */
function markingEntry(paths: StruktPaths): { entry: string; started: () => boolean } {
  const mark = join(paths.home, 'spawned');
  const entry = join(paths.home, 'entry.mjs');
  writeFileSync(
    entry,
    `import { writeFileSync } from 'node:fs'; writeFileSync(${JSON.stringify(mark)}, '1');`,
  );
  return { entry, started: () => existsSync(mark) };
}

describe('finding the daemon', () => {
  it('tells nothing running from a stale runtime file or a refused socket', async () => {
    const paths = tempHome();
    expect(await probeDaemon(paths)).toEqual({ state: 'none' });
    // A dead pid.
    writeRuntimeInfo(paths, {
      pid: 999_999,
      socket: paths.socket,
      token: newToken(),
      version: 't',
      startedAt: 0,
    });
    expect(await probeDaemon(paths)).toEqual({ state: 'none' });
    // A live pid, but nothing listens where the socket should be.
    writeFileSync(paths.socket, '');
    writeRuntimeInfo(paths, {
      pid: process.pid,
      socket: paths.socket,
      token: newToken(),
      version: 't',
      startedAt: 0,
    });
    expect(await probeDaemon(paths)).toEqual({ state: 'none' });
  });

  it('takes a daemon that answers slowly for busy, not gone', async () => {
    const paths = tempHome();
    await fakeDaemon(paths, { ms: 1500 });
    expect(await probeDaemon(paths, 200)).toEqual({ state: 'busy', pid: process.pid });
    const up = await probeDaemon(paths, 5000);
    expect(up.state).toBe('up');
    if (up.state === 'up') await up.connection.client.close();
  });

  it('takes a live process in the lock file for a daemon still starting', async () => {
    const paths = tempHome();
    writeFileSync(paths.lock, String(process.ppid));
    expect(await probeDaemon(paths)).toEqual({ state: 'starting', pid: process.ppid });
  });

  it('waits for a busy daemon instead of starting a second one', { timeout: 20_000 }, async () => {
    const paths = tempHome();
    const delay = { ms: 4000 };
    await fakeDaemon(paths, delay);
    const { entry, started } = markingEntry(paths);
    // It catches up after a while.
    setTimeout(() => (delay.ms = 0), 3000);
    const daemon = await ensureDaemon({ home: paths.home, entry, timeoutMs: 15_000 });
    expect(daemon.started).toBe(false);
    expect(started()).toBe(false);
    await daemon.client.close();
  });

  it('starts one when nothing runs, and says so when it stops at once', { timeout: 20_000 }, async () => {
    const paths = tempHome();
    const { entry, started } = markingEntry(paths);
    // The entry exits without serving: a daemon that failed at start.
    await expect(ensureDaemon({ home: paths.home, entry, timeoutMs: 10_000 })).rejects.toThrow(
      /stopped right after starting/,
    );
    expect(started()).toBe(true);
  });
});

describe('a lost connection', () => {
  it('is a refused or missing socket, or a token the daemon no longer takes', () => {
    const refused = Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' });
    expect(connectionLost(new Error('fetch failed', { cause: refused }))).toBe(true);
    expect(connectionLost(Object.assign(new Error('gone'), { code: 'ENOENT' }))).toBe(true);
    expect(connectionLost({ message: 'no', data: { httpStatus: 401, code: 'UNAUTHORIZED' } })).toBe(true);
    expect(connectionLost(new Error('That space is archived.'))).toBe(false);
    expect(connectionLost({ data: { httpStatus: 409, code: 'CONFLICT' } })).toBe(false);
    expect(connectionLost(undefined)).toBe(false);
  });
});
