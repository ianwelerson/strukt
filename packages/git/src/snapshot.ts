import { copyFile, mkdtemp, rm, stat, utimes } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { git, GitError, gitOk } from './run';

const IDENT = {
  GIT_AUTHOR_NAME: 'strukt',
  GIT_AUTHOR_EMAIL: 'strukt@localhost',
  GIT_COMMITTER_NAME: 'strukt',
  GIT_COMMITTER_EMAIL: 'strukt@localhost',
};

/** Where the AI turns' snapshots live: `refs/strukt/turns/<turnId>/before` and `/after`. */
export const turnRef = (turnId: string, side: 'before' | 'after'): string => {
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(turnId)) throw new Error('Not a turn id.');
  return `refs/strukt/turns/${turnId}/${side}`;
};

/**
 * Saves the worktree's files as they are now (uncommitted and untracked ones too, not ignored
 * ones) as a commit under `ref`. HEAD, the index and the files are left alone. It starts from a
 * copy of the real index, so git only hashes files that changed since the last `git add`.
 */
export async function snapshotWorktree(worktree: string, ref: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'strukt-snap-'));
  const index = path.join(dir, 'index');
  const env = { GIT_INDEX_FILE: index };
  try {
    const head = (await gitOk(['rev-parse', '--verify', '--quiet', 'HEAD'], { cwd: worktree }))
      ? (await git(['rev-parse', 'HEAD'], { cwd: worktree })).trim()
      : null;
    const real = path.resolve(
      worktree,
      (await git(['rev-parse', '--git-path', 'index'], { cwd: worktree })).trim(),
    );
    // The copy keeps the real index's time. git trusts an entry's saved stat only when the file
    // is older than the index; a copy made now would make a file changed in the same second as
    // the last `git add` (same size) look unchanged, and the snapshot would miss the edit.
    const copied = await copyFile(real, index).then(
      async () => {
        const { atime, mtime } = await stat(real);
        await utimes(index, atime, mtime);
        return true;
      },
      () => false,
    );
    if (!copied && head) await git(['read-tree', head], { cwd: worktree, env });
    await git(['add', '-A', '--', '.'], { cwd: worktree, env });
    const tree = (await git(['write-tree'], { cwd: worktree, env })).trim();
    const commit = (
      await git(['commit-tree', tree, ...(head ? ['-p', head] : []), '-m', `strukt snapshot ${ref}`], {
        cwd: worktree,
        env: IDENT,
      })
    ).trim();
    await git(['update-ref', ref, commit], { cwd: worktree });
    return commit;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** A file in a commit, by its path relative to the worktree. */
export async function readCommitFile(
  worktree: string,
  commit: string,
  file: string,
): Promise<{ exists: boolean; text: string }> {
  try {
    const text = await git(['cat-file', 'blob', `${commit}:./${file}`], { cwd: worktree });
    return { exists: true, text };
  } catch (error) {
    if (error instanceof GitError) return { exists: false, text: '' };
    throw error;
  }
}

/** Deletes refs under a prefix, e.g. every turn snapshot of a removed space. */
export async function deleteRefs(worktree: string, prefix: string): Promise<void> {
  const refs = (await git(['for-each-ref', '--format=%(refname)', prefix], { cwd: worktree }))
    .split('\n')
    .filter(Boolean);
  if (!refs.length) return;
  await git(['update-ref', '--stdin'], { cwd: worktree, input: refs.map((r) => `delete ${r}\n`).join('') });
}
