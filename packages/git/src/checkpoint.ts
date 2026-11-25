import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { git } from './run';

const REF_PREFIX = 'refs/strukt/checkpoints/';

/**
 * Saves everything in a worktree, including uncommitted and untracked files (but not ignored
 * ones), as a commit under refs/strukt/checkpoints/<name>. HEAD, the index and the files are
 * left exactly as they were.
 */
export async function createCheckpoint(worktreePath: string, name: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'strukt-index-'));
  const env = { GIT_INDEX_FILE: path.join(dir, 'index') };
  try {
    const head = (await git(['rev-parse', 'HEAD'], { cwd: worktreePath })).trim();
    await git(['read-tree', head], { cwd: worktreePath, env });
    await git(['add', '-A', '--', '.'], { cwd: worktreePath, env });
    const tree = (await git(['write-tree'], { cwd: worktreePath, env })).trim();
    const commit = (
      await git(['commit-tree', tree, '-p', head, '-m', `strukt checkpoint ${name}`], {
        cwd: worktreePath,
        env: {
          GIT_AUTHOR_NAME: 'strukt',
          GIT_AUTHOR_EMAIL: 'strukt@localhost',
          GIT_COMMITTER_NAME: 'strukt',
          GIT_COMMITTER_EMAIL: 'strukt@localhost',
        },
      })
    ).trim();
    await git(['update-ref', `${REF_PREFIX}${name}`, commit], { cwd: worktreePath });
    return commit;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/**
 * Puts a checkpoint's files back into a worktree as uncommitted changes. HEAD stays on the
 * branch; files new since HEAD come back untracked, edits come back unstaged.
 */
export async function restoreCheckpoint(worktreePath: string, name: string): Promise<void> {
  const ref = `${REF_PREFIX}${name}`;
  await git(['checkout', ref, '--', '.'], { cwd: worktreePath });
  await git(['reset', '--quiet'], { cwd: worktreePath });
}

export async function deleteCheckpoint(repo: string, name: string): Promise<void> {
  await git(['update-ref', '-d', `${REF_PREFIX}${name}`], { cwd: repo });
}
