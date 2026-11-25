import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { git, GitError } from './run';

/** One path's state under a folder, from `git status`. */
export interface PathState {
  /** Relative to the repo root. */
  path: string;
  state: 'changed' | 'new' | 'deleted';
}

/** Changed, new and deleted files under `dir` (relative to the repo root). Ignored files are left out. */
export async function pathStates(repo: string, dir: string): Promise<PathState[]> {
  const out = await git(['status', '--porcelain=v1', '-z', '--untracked-files=all', '--', dir], {
    cwd: repo,
  });
  const states: PathState[] = [];
  const parts = out.split('\0');
  for (let i = 0; i < parts.length; i++) {
    const entry = parts[i]!;
    if (entry.length < 4) continue;
    const xy = entry.slice(0, 2);
    const file = entry.slice(3);
    // A rename names the old path next; it shows as the new one.
    if (xy[0] === 'R' || xy[0] === 'C') i++;
    states.push({
      path: file,
      state: xy === '??' ? 'new' : xy.includes('D') ? 'deleted' : 'changed',
    });
  }
  return states;
}

/** Files git tracks under `dir`. */
export async function trackedFiles(repo: string, dir: string): Promise<string[]> {
  const out = await git(['ls-files', '-z', '--', dir], { cwd: repo });
  return out.split('\0').filter(Boolean);
}

/** Files with changes outside `dir`: what makes a checkout not clean for a config commit. */
export async function changesOutside(repo: string, dir: string): Promise<string[]> {
  const out = await git(['status', '--porcelain=v1', '-z', '--untracked-files=normal'], { cwd: repo });
  return out
    .split('\0')
    .filter((e) => e.length > 3)
    .map((e) => e.slice(3))
    .filter((f) => f !== dir && !f.startsWith(`${dir.replace(/\/$/, '')}/`));
}

/** A file's content at a commit, or null when it isn't there. */
export async function fileAt(repo: string, ref: string, file: string): Promise<string | null> {
  try {
    return await git(['show', `${ref}:${file}`], { cwd: repo });
  } catch (error) {
    if (error instanceof GitError) return null;
    throw error;
  }
}

/** The current branch of a checkout, or null when HEAD is detached. */
export async function currentBranch(repo: string): Promise<string | null> {
  const name = (await git(['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: repo }).catch(() => '')).trim();
  return name && name !== 'HEAD' ? name : null;
}

/**
 * Commits only these paths in the checkout, on its current branch: their changes, additions
 * and deletions, nothing else that is staged. Returns the new commit's sha. Never pushes.
 */
export async function commitPaths(repo: string, paths: readonly string[], message: string): Promise<string> {
  if (!paths.length) throw new Error('Nothing to commit.');
  await git(['add', '-A', '--', ...paths], { cwd: repo });
  await git(['commit', '--quiet', '--no-verify', '-m', message, '--only', '--', ...paths], { cwd: repo });
  return (await git(['rev-parse', 'HEAD'], { cwd: repo })).trim();
}

/** One file a commit sets (content) or removes (null), relative to the repo root. */
export interface CommitFile {
  path: string;
  content: Buffer | string | null;
}

/**
 * Builds a commit without touching any checkout: the tree of `treeFrom` with these files set
 * or removed, on top of `parents`. The commit is built in a separate index and no ref moves.
 * Returns the commit's sha.
 */
export async function commitTree(
  repo: string,
  opts: { treeFrom: string; parents: readonly string[]; message: string; files: readonly CommitFile[] },
): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'strukt-index-'));
  const env = { GIT_INDEX_FILE: path.join(dir, 'index') };
  try {
    const from = (await git(['rev-parse', '--verify', `${opts.treeFrom}^{commit}`], { cwd: repo })).trim();
    await git(['read-tree', from], { cwd: repo, env });
    for (const f of opts.files) {
      if (f.content === null) {
        await git(['update-index', '--force-remove', '--', f.path], { cwd: repo, env });
        continue;
      }
      const sha = (
        await git(['hash-object', '-w', '--stdin'], {
          cwd: repo,
          input: typeof f.content === 'string' ? f.content : f.content.toString('utf8'),
        })
      ).trim();
      await git(['update-index', '--add', '--cacheinfo', `100644,${sha},${f.path}`], { cwd: repo, env });
    }
    const tree = (await git(['write-tree'], { cwd: repo, env })).trim();
    const parents: string[] = [];
    for (const p of opts.parents)
      parents.push('-p', (await git(['rev-parse', '--verify', `${p}^{commit}`], { cwd: repo })).trim());
    return (await git(['commit-tree', tree, ...parents, '-m', opts.message], { cwd: repo })).trim();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/**
 * Makes a new branch from `base` with one commit that sets these files (content) or removes
 * them (null), without touching any checkout: the commit is built in a separate index. The
 * branch must not exist yet. Returns the commit's sha.
 */
export async function commitFilesToNewBranch(
  repo: string,
  opts: {
    base: string;
    branch: string;
    message: string;
    files: readonly CommitFile[];
  },
): Promise<string> {
  const commit = await commitTree(repo, {
    treeFrom: opts.base,
    parents: [opts.base],
    message: opts.message,
    files: opts.files,
  });
  // The empty old value makes this fail when the branch already exists.
  await git(['update-ref', `refs/heads/${opts.branch}`, commit, ''], { cwd: repo });
  return commit;
}

/**
 * Adds one commit to an existing branch without touching any checkout. With `merge`, the commit
 * also has that ref as a parent and starts from its tree: the branch then holds everything
 * `merge` has, with these files on top (a merge that keeps these files as they are). The
 * branch moves only if it is still where it was. Returns the commit's sha.
 */
export async function commitFilesOnBranch(
  repo: string,
  opts: { branch: string; message: string; files: readonly CommitFile[]; merge?: string },
): Promise<string> {
  const ref = `refs/heads/${opts.branch}`;
  const tip = (await git(['rev-parse', '--verify', `${ref}^{commit}`], { cwd: repo })).trim();
  const commit = await commitTree(repo, {
    treeFrom: opts.merge ?? tip,
    parents: opts.merge ? [tip, opts.merge] : [tip],
    message: opts.message,
    files: opts.files,
  });
  await git(['update-ref', ref, commit, tip], { cwd: repo });
  return commit;
}
