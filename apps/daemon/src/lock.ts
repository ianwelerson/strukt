import { isAlive } from '@strukt/api';
import { randomBytes } from 'node:crypto';
import {
  closeSync,
  constants,
  fstatSync,
  ftruncateSync,
  linkSync,
  openSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
  writeSync,
} from 'node:fs';

/** A lock younger than this whose owner is alive counts as a daemon still starting up. */
const STARTING_GRACE_MS = 15_000;
/** A takeover guard older than this was left by a process that died mid-takeover. */
const GUARD_STALE_MS = 10_000;

/**
 * `open(2)`'s O_EXLOCK on macOS: the file is opened with an exclusive `flock` taken atomically.
 * Node passes numeric flags through to the system call. The kernel drops the lock when the
 * process exits for any reason, and libuv opens with O_CLOEXEC, so no child inherits it.
 */
const O_EXLOCK = 0x20;

export type LockResult = { ok: true; release: () => void } | { ok: false; holder: number };

export interface LockOptions {
  /** Use the kernel lock (macOS). Defaults to whether this is macOS. */
  kernel?: boolean;
}

/**
 * Takes the single-instance lock. On macOS it is a kernel lock (`flock`) on an open file that
 * also holds our pid: only one process can hold it, and a crashed daemon's lock goes with its
 * process, so there is no stale lock to take over. Elsewhere (CI) it is a file created
 * atomically with our pid, and a stale one is taken over under a guard file, so two starts can't
 * both take it.
 *
 * `answers()` says whether a daemon answers on the socket. A live process named in the lock file
 * that answers keeps it (a daemon from an older build that didn't take the kernel lock).
 */
export async function acquireLock(
  file: string,
  answers: () => Promise<boolean>,
  options: LockOptions = {},
): Promise<LockResult> {
  return (options.kernel ?? process.platform === 'darwin')
    ? kernelLock(file, answers)
    : fileLock(file, answers);
}

async function kernelLock(file: string, answers: () => Promise<boolean>): Promise<LockResult> {
  let fd: number;
  try {
    fd = openSync(file, constants.O_RDWR | constants.O_CREAT | constants.O_NONBLOCK | O_EXLOCK, 0o600);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'EAGAIN' || code === 'EWOULDBLOCK') return { ok: false, holder: readHolder(file) ?? -1 };
    throw error;
  }
  const previous = readHolder(file);
  if (previous !== null && previous !== process.pid && isAlive(previous) && (await answers())) {
    closeSync(fd);
    return { ok: false, holder: previous };
  }
  ftruncateSync(fd, 0);
  writeSync(fd, String(process.pid), 0);
  let held = true;
  return {
    ok: true,
    release: () => {
      if (!held) return;
      held = false;
      // Removed while still held, so nobody can be waiting on this file when the lock goes.
      try {
        const mine = fstatSync(fd);
        const now = statSync(file);
        if (mine.ino === now.ino && mine.dev === now.dev) rmSync(file, { force: true });
      } catch {
        // Already gone.
      }
      closeSync(fd);
    },
  };
}

async function fileLock(file: string, answers: () => Promise<boolean>): Promise<LockResult> {
  for (let attempt = 0; attempt < 50; attempt++) {
    // Linked into place whole, so nobody ever reads a lock file without its pid.
    const tmp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}`;
    writeFileSync(tmp, String(process.pid), { mode: 0o600 });
    try {
      linkSync(tmp, file);
      return {
        ok: true,
        release: () => {
          if (readHolder(file) === process.pid) rmSync(file, { force: true });
        },
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    } finally {
      rmSync(tmp, { force: true });
    }
    const holder = readHolder(file);
    if (holder === process.pid) return { ok: false, holder };
    if (holder !== null && isAlive(holder)) {
      const age = Date.now() - mtime(file);
      if (age < STARTING_GRACE_MS || (await answers())) return { ok: false, holder };
    }
    // Stale. One process at a time may remove it, and only if it still names the stale holder.
    const guard = `${file}.takeover`;
    let guardFd: number | undefined;
    try {
      guardFd = openSync(guard, 'wx', 0o600);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      if (Date.now() - mtime(guard) > GUARD_STALE_MS) rmSync(guard, { force: true });
      await new Promise((r) => setTimeout(r, 20 + Math.random() * 30));
      continue;
    }
    try {
      if (readHolder(file) === holder) rmSync(file, { force: true });
    } finally {
      closeSync(guardFd);
      rmSync(guard, { force: true });
    }
  }
  return { ok: false, holder: readHolder(file) ?? -1 };
}

function readHolder(file: string): number | null {
  try {
    const pid = Number.parseInt(readFileSync(file, 'utf8').trim(), 10);
    return Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

function mtime(file: string): number {
  try {
    return statSync(file).mtimeMs;
  } catch {
    return 0;
  }
}
