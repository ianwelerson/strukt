import { constants } from 'node:fs';
import { lstat, mkdir, open, readFile } from 'node:fs/promises';
import path from 'node:path';
import { rewritePorts } from './ports';

/** Resolves `rel` inside `root`, refusing anything that would escape it. */
export function insideRoot(root: string, rel: string): string {
  const full = path.resolve(root, rel);
  const base = path.resolve(root);
  if (full !== base && !full.startsWith(base + path.sep)) throw new Error(`Path leaves the project: ${rel}`);
  return full;
}

/**
 * Refuses a path when any component below `root` is a symlink (or `rel` escapes `root`). A branch
 * can commit symlinks, so a space must never follow one when it reads or writes on your behalf.
 */
export async function assertNoSymlinks(root: string, rel: string): Promise<string> {
  const full = insideRoot(root, rel);
  const parts = path.relative(path.resolve(root), full).split(path.sep).filter(Boolean);
  let current = path.resolve(root);
  for (const part of parts) {
    current = path.join(current, part);
    const info = await lstat(current).catch(() => null);
    if (!info) break;
    if (info.isSymbolicLink())
      throw new Error(`Refusing to follow a symlink: ${path.relative(root, current)}`);
  }
  return full;
}

/** Writes a new file without following symlinks and without replacing an existing file. */
export async function writeFileSafely(root: string, rel: string, data: string | Uint8Array): Promise<void> {
  const full = await assertNoSymlinks(root, rel);
  await mkdir(path.dirname(full), { recursive: true });
  await assertNoSymlinks(root, rel);
  const handle = await open(
    full,
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
    0o600,
  );
  try {
    await handle.writeFile(data);
  } finally {
    await handle.close();
  }
}

export interface CopyResult {
  copied: string[];
  missing: string[];
  ports: Record<string, number>;
}

/**
 * Copies untracked files (like .env) from the main checkout into a new space. Env files get their
 * port variables moved into the space's port block. Symlinks are not followed.
 */
export async function copyFilesIntoSpace(
  fromRoot: string,
  toRoot: string,
  files: readonly string[],
  portBlock: number,
): Promise<CopyResult> {
  const result: CopyResult = { copied: [], missing: [], ports: {} };
  let next = portBlock;
  for (const rel of files) {
    const src = await assertNoSymlinks(fromRoot, rel).catch(() => null);
    const info = src ? await lstat(src).catch(() => null) : null;
    if (!src || !info || !info.isFile()) {
      result.missing.push(rel);
      continue;
    }
    if (/(^|\/)\.env(\.[\w-]+)?$/.test(rel)) {
      const { text, ports } = rewritePorts(await readFile(src, 'utf8'), next);
      next += Object.keys(ports).length;
      Object.assign(result.ports, ports);
      await writeFileSafely(toRoot, rel, text);
    } else {
      await writeFileSafely(toRoot, rel, await readFile(src));
    }
    result.copied.push(rel);
  }
  return result;
}
