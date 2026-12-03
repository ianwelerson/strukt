import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { acquireLock } from './lock';

const fixture = fileURLToPath(new URL('../test/fixtures/take-lock.ts', import.meta.url));
const tsx = pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href;

const dirs: string[] = [];
function lockFile(): string {
  const dir = mkdtempSync(join(tmpdir(), 'strukt-lock-'));
  dirs.push(dir);
  return join(dir, 'daemon.lock');
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const no = async () => false;
const yes = async () => true;
// A pid that is alive but is not this process: the test runner's parent.
const otherLivePid = process.ppid;
const minuteAgo = () => Date.now() / 1000 - 60;
const kernelOk = process.platform === 'darwin';

/**
 * Starts `n` processes that all try to take the lock at the same moment. Each gets 3 s to boot
 * first, and the winner holds the lock 5 s: on a slow runner a process that starts late must still
 * find it held, not released and free to take.
 */
function race(file: string, n: number, mode: 'kernel' | 'file', holdMs = 5000) {
  const goAt = Date.now() + 3000;
  return Promise.all(
    Array.from(
      { length: n },
      () =>
        new Promise<{ ok: boolean; pid: number }>((resolve, reject) => {
          const child = spawn(process.execPath, [
            '--import',
            tsx,
            fixture,
            file,
            String(goAt),
            String(holdMs),
            mode,
          ]);
          let out = '';
          child.stdout.on('data', (d: Buffer) => (out += d.toString()));
          child.on('error', reject);
          child.on('exit', () => {
            try {
              resolve(JSON.parse(out.trim().split('\n')[0]!) as { ok: boolean; pid: number });
            } catch (error) {
              reject(error instanceof Error ? error : new Error(String(error)));
            }
          });
        }),
    ),
  );
}

describe.each([...(kernelOk ? [['kernel lock', 'kernel'] as const] : []), ['file lock', 'file'] as const])(
  'single-instance lock: %s',
  (_name, mode) => {
    const options = { kernel: mode === 'kernel' };

    it('is taken once and released', async () => {
      const file = lockFile();
      const lock = await acquireLock(file, no, options);
      expect(lock.ok).toBe(true);
      expect(readFileSync(file, 'utf8')).toBe(String(process.pid));
      // Held: even this process can't take it twice.
      expect(await acquireLock(file, no, options)).toMatchObject({ ok: false });
      if (lock.ok) lock.release();
      expect(existsSync(file)).toBe(false);
      const again = await acquireLock(file, no, options);
      expect(again.ok).toBe(true);
      if (again.ok) again.release();
    });

    it('takes over a lock left by a dead process', async () => {
      const file = lockFile();
      writeFileSync(file, '999999');
      const lock = await acquireLock(file, no, options);
      expect(lock.ok).toBe(true);
      if (lock.ok) lock.release();
    });

    it('respects a live owner that answers on the socket', async () => {
      const file = lockFile();
      writeFileSync(file, String(otherLivePid));
      utimesSync(file, minuteAgo(), minuteAgo());
      expect(await acquireLock(file, yes, options)).toEqual({ ok: false, holder: otherLivePid });
    });

    it(
      'gives it to exactly one of several daemons starting at once over a stale lock',
      { timeout: 30_000 },
      async () => {
        const file = lockFile();
        // Left by a crash, long ago.
        writeFileSync(file, '999999');
        utimesSync(file, minuteAgo(), minuteAgo());
        const results = await race(file, 6, mode);
        expect(results.filter((r) => r.ok)).toHaveLength(1);
      },
    );
  },
);

describe.skipIf(!kernelOk)('single-instance lock: kernel lock only', () => {
  it('goes with its process when that process is killed', { timeout: 30_000 }, async () => {
    const file = lockFile();
    // The first holds the lock, then is killed without releasing it.
    const goAt = Date.now() + 500;
    const holder = spawn(process.execPath, ['--import', tsx, fixture, file, String(goAt), '60000', 'kernel']);
    await new Promise<void>((resolve) => holder.stdout.once('data', () => resolve()));
    expect(await acquireLock(file, no, { kernel: true })).toEqual({ ok: false, holder: holder.pid });
    holder.kill('SIGKILL');
    await new Promise((r) => holder.once('exit', r));
    // Its pid is still in the file, but the kernel lock is gone with it.
    const lock = await acquireLock(file, no, { kernel: true });
    expect(lock.ok).toBe(true);
    if (lock.ok) lock.release();
  });

  it('ignores a live pid in the file when nothing answers (a reused pid)', async () => {
    const file = lockFile();
    writeFileSync(file, String(otherLivePid));
    const lock = await acquireLock(file, no, { kernel: true });
    expect(lock.ok).toBe(true);
    if (lock.ok) lock.release();
  });
});

describe('single-instance lock: file lock only', () => {
  it('respects a live owner that is still starting', async () => {
    const file = lockFile();
    writeFileSync(file, String(otherLivePid));
    expect(await acquireLock(file, no, { kernel: false })).toEqual({ ok: false, holder: otherLivePid });
  });

  it('treats an old lock whose owner never answers as stale (a reused pid)', async () => {
    const file = lockFile();
    writeFileSync(file, String(otherLivePid));
    utimesSync(file, minuteAgo(), minuteAgo());
    const lock = await acquireLock(file, no, { kernel: false });
    expect(lock.ok).toBe(true);
    if (lock.ok) lock.release();
  });
});
