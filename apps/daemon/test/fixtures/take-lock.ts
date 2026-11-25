/**
 * Plays one daemon starting: waits for the go time, takes the single-instance lock, prints
 * whether it got it, then holds it for a while (or until killed) so the others race against a
 * held lock.
 */
import { acquireLock } from '../../src/lock';

const [file, goAt, holdMs, kernel] = process.argv.slice(2);
if (!file || !goAt) throw new Error('usage: take-lock <file> <goAt> [holdMs] [kernel|file]');

await new Promise((r) => setTimeout(r, Math.max(0, Number(goAt) - Date.now())));
const lock = await acquireLock(file, async () => false, kernel ? { kernel: kernel === 'kernel' } : {});
process.stdout.write(`${JSON.stringify({ ok: lock.ok, pid: process.pid })}\n`);
await new Promise((r) => setTimeout(r, Number(holdMs ?? 1500)));
if (lock.ok) lock.release();
process.exit(0);
