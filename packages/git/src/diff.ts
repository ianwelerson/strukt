import { git, GitError } from './run';

export interface ChangedFile {
  /** Path relative to the worktree. */
  path: string;
  /** Lines added and removed; null for binary files. */
  added: number | null;
  deleted: number | null;
  status: 'added' | 'modified' | 'deleted' | 'untracked';
}

/** Git's empty tree: the base of a repo with no commits yet. */
export const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';

/** The commit the space's work started from: where HEAD and the base branch meet. */
export async function diffBase(worktree: string, base: string): Promise<string> {
  try {
    return (await git(['merge-base', 'HEAD', base], { cwd: worktree })).trim();
  } catch (error) {
    if (!(error instanceof GitError)) throw error;
  }
  try {
    await git(['rev-parse', '--verify', '--quiet', 'HEAD'], { cwd: worktree });
    return 'HEAD';
  } catch (error) {
    if (error instanceof GitError) return EMPTY_TREE;
    throw error;
  }
}

const count = (s: string | undefined) => (s === undefined || s === '-' ? null : Number(s));

/**
 * Every file that differs from `base` in the worktree, committed or not, plus untracked
 * files. Paths are relative to the worktree.
 */
export async function changedFiles(worktree: string, base: string): Promise<ChangedFile[]> {
  const from = await diffBase(worktree, base);
  const [numstat, names, untracked] = await Promise.all([
    git(['diff', '--numstat', '-z', '--no-renames', from, '--'], { cwd: worktree }),
    git(['diff', '--name-status', '-z', '--no-renames', from, '--'], { cwd: worktree }),
    git(['ls-files', '--others', '--exclude-standard', '-z'], { cwd: worktree }),
  ]);
  const status = new Map<string, ChangedFile['status']>();
  const parts = names.split('\0').filter(Boolean);
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const code = parts[i]!;
    status.set(parts[i + 1]!, code === 'A' ? 'added' : code === 'D' ? 'deleted' : 'modified');
  }
  const files: ChangedFile[] = [];
  for (const record of numstat.split('\0').filter(Boolean)) {
    const [added, deleted, ...rest] = record.split('\t');
    const path = rest.join('\t');
    files.push({
      path,
      added: count(added),
      deleted: count(deleted),
      status: status.get(path) ?? 'modified',
    });
  }
  for (const path of untracked.split('\0').filter(Boolean)) {
    const out = await git(['diff', '--no-index', '--numstat', '--', '/dev/null', path], {
      cwd: worktree,
    }).catch((e: unknown) => {
      // `diff --no-index` exits 1 when the files differ, which they always do here.
      if (e instanceof GitError && e.code === 1) return e.stdout;
      throw e;
    });
    const [added] = out.split('\t');
    files.push({ path, added: added ? count(added) : null, deleted: 0, status: 'untracked' });
  }
  return files.sort((a, b) => a.path.localeCompare(b.path));
}

/** A unified diff of one changed file against `base`. The path must be one `changedFiles` lists. */
export async function fileDiff(worktree: string, base: string, path: string): Promise<string> {
  const files = await changedFiles(worktree, base);
  const file = files.find((f) => f.path === path);
  if (!file) return '';
  if (file.status === 'untracked') {
    return git(['diff', '--no-index', '--', '/dev/null', path], { cwd: worktree }).catch((e: unknown) => {
      if (e instanceof GitError && e.code === 1) return e.stdout;
      throw e;
    });
  }
  return git(['diff', '--no-renames', await diffBase(worktree, base), '--', path], { cwd: worktree });
}
