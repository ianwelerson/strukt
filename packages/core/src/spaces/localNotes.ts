import { git } from '@strukt/git';
import { SHARED_STRUKT_NAMES, STRUKT_DIR, STRUKT_LOCAL_DIR } from '@strukt/shared';
import { lstat, mkdir, readdir, rename } from 'node:fs/promises';
import path from 'node:path';

/**
 * Moves a space's own files from `.strukt/` into `.strukt/local/` (ADR 0015). Spaces made
 * before kept their brief, notes, ticket, evidence and attachments straight in `.strukt/`, where
 * the project's shared config now lives. Shared names, files git tracks and links are left
 * alone; a name already in `local/` is never overwritten. Safe to run again.
 */
export async function moveSpaceNotesToLocal(worktree: string): Promise<string[]> {
  const dir = path.join(worktree, STRUKT_DIR);
  const info = await lstat(dir).catch(() => null);
  if (!info?.isDirectory()) return [];
  const names = (await readdir(dir).catch(() => [] as string[])).filter(
    (n) => !SHARED_STRUKT_NAMES.includes(n) && !n.endsWith('.tmp'),
  );
  if (!names.length) return [];
  const tracked = new Set(
    (await git(['ls-files', '-z', '--', STRUKT_DIR], { cwd: worktree }).catch(() => ''))
      .split('\0')
      .filter(Boolean)
      .map((f) => f.split('/')[1]),
  );
  const local = path.join(dir, STRUKT_LOCAL_DIR);
  const localInfo = await lstat(local).catch(() => null);
  if (localInfo && !localInfo.isDirectory()) return [];
  await mkdir(local, { recursive: true });
  const moved: string[] = [];
  for (const name of names) {
    if (tracked.has(name)) continue;
    const from = path.join(dir, name);
    const entry = await lstat(from).catch(() => null);
    if (!entry || entry.isSymbolicLink()) continue;
    const to = path.join(local, name);
    if (await lstat(to).catch(() => null)) continue;
    await rename(from, to);
    moved.push(name);
  }
  return moved;
}
