import { LEGACY_STRUKT_EXCLUDES, STRUKT_EXCLUDES } from '@strukt/shared';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { branchExists, isValidBranchName } from './repo';
import { git } from './run';

export interface Worktree {
  path: string;
  head: string;
  branch?: string;
  locked: boolean;
  prunable: boolean;
}

/** Parses `git worktree list --porcelain`. */
export function parseWorktrees(out: string): Worktree[] {
  return out
    .trim()
    .split(/\n\n+/)
    .filter(Boolean)
    .map((block) => {
      const lines = block.split('\n');
      const get = (k: string) => lines.find((l) => l.startsWith(`${k} `))?.slice(k.length + 1);
      const branch = get('branch')?.replace(/^refs\/heads\//, '');
      return {
        path: get('worktree') ?? '',
        head: get('HEAD') ?? '',
        ...(branch ? { branch } : {}),
        locked: lines.some((l) => l === 'locked' || l.startsWith('locked ')),
        prunable: lines.some((l) => l === 'prunable' || l.startsWith('prunable ')),
      };
    });
}

export async function listWorktrees(repo: string): Promise<Worktree[]> {
  return parseWorktrees(await git(['worktree', 'list', '--porcelain'], { cwd: repo }));
}

export interface AddWorktreeOptions {
  /** Folder for the new worktree. Must not exist yet. */
  path: string;
  branch: string;
  /** What a new branch starts from, e.g. "origin/main" or another space's branch. */
  base: string;
}

/**
 * Creates a worktree for a space. A new branch starts from `base`; an existing branch is reused
 * as it is (base is ignored), so reopening work never loses commits.
 */
export async function addWorktree(repo: string, opts: AddWorktreeOptions): Promise<{ reused: boolean }> {
  if (!(await isValidBranchName(repo, opts.branch)))
    throw new Error(`Not a valid branch name: ${opts.branch}`);
  await mkdir(path.dirname(opts.path), { recursive: true });
  if (await branchExists(repo, opts.branch)) {
    await git(['worktree', 'add', '--', opts.path, opts.branch], { cwd: repo });
    return { reused: true };
  }
  await git(['worktree', 'add', '--no-track', '-b', opts.branch, '--', opts.path, opts.base], { cwd: repo });
  return { reused: false };
}

/** Removes a worktree folder. The branch stays. */
export async function removeWorktree(
  repo: string,
  worktreePath: string,
  { force = false } = {},
): Promise<void> {
  await git(['worktree', 'remove', ...(force ? ['--force'] : []), '--', worktreePath], { cwd: repo });
}

/**
 * Keeps a space's local `.strukt/local/` files (notes, ticket, evidence) out of git status while
 * the project's shared config in `.strukt/` can still be committed (ADR 0012, ADR 0015).
 * Replaces the older rules, which hid the whole folder or all but a few files.
 */
export async function excludeStruktLocal(worktreePath: string): Promise<void> {
  const file = (
    await git(['rev-parse', '--path-format=absolute', '--git-path', 'info/exclude'], { cwd: worktreePath })
  ).trim();
  await mkdir(path.dirname(file), { recursive: true });
  const lines = (await readFile(file, 'utf8').catch(() => ''))
    .split('\n')
    .filter((l) => !LEGACY_STRUKT_EXCLUDES.includes(l));
  while (lines.length && lines.at(-1) === '') lines.pop();
  for (const pattern of STRUKT_EXCLUDES) if (!lines.includes(pattern)) lines.push(pattern);
  await writeFile(file, `${lines.join('\n')}\n`);
}

/** Keeps a path (like ".strukt/") out of git status without touching the repo's .gitignore. */
export async function excludeFromGit(worktreePath: string, pattern: string): Promise<void> {
  const file = (
    await git(['rev-parse', '--path-format=absolute', '--git-path', 'info/exclude'], { cwd: worktreePath })
  ).trim();
  await mkdir(path.dirname(file), { recursive: true });
  const current = await readFile(file, 'utf8').catch(() => '');
  if (current.split('\n').includes(pattern)) return;
  await writeFile(file, `${current}${current && !current.endsWith('\n') ? '\n' : ''}${pattern}\n`);
}
