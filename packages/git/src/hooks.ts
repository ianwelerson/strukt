import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { cp, lstat } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { cleanGitEnv } from './run';

/**
 * Git hooks in a space. A worktree shares the repository's `.git/hooks`, so hooks installed
 * there (lefthook, simple-git-hooks, pre-commit) run in every space. A hook manager that sets
 * `core.hooksPath` to a folder in the working tree (husky's `.husky/_`) is different: that folder
 * is usually gitignored, so a new worktree doesn't have it, and git then skips every hook
 * without a word.
 */

/** A space whose hooks won't run: the folder git looks for, and where a copy can come from. */
export interface HooksProblem {
  /** The missing folder as git config names it, relative to the space when it is (`.husky/_`). */
  path: string;
  /** The same folder in the main checkout, when it is there to copy. */
  from: string | null;
}

/** Runs git without Strukt's own `-c core.hooksPath` override, so it reads your config. */
function plainGit(args: readonly string[], cwd: string): Promise<string | null> {
  return new Promise((resolve) => {
    execFile('git', [...args], { cwd, env: cleanGitEnv(), timeout: 10_000 }, (error, stdout) =>
      resolve(error ? null : String(stdout)),
    );
  });
}

/**
 * `core.hooksPath` as your own git reads it in `cwd` (worktree, repository and global config),
 * or null when it isn't set.
 */
export async function configuredHooksPath(cwd: string): Promise<string | null> {
  const out = await plainGit(['config', '--show-scope', '--get-all', 'core.hooksPath'], cwd);
  if (!out) return null;
  const values = out
    .split('\n')
    .map((line) => line.split('\t'))
    .filter(([scope, value]) => scope !== 'command' && value !== undefined && value.trim() !== '')
    .map(([, value]) => value!.trim());
  return values.at(-1) ?? null;
}

/** The main checkout of the repository a worktree belongs to, or null for a bare one. */
export async function mainCheckoutOf(cwd: string): Promise<string | null> {
  const out = await plainGit(['rev-parse', '--path-format=absolute', '--git-common-dir'], cwd);
  const common = out?.trim();
  if (!common || path.basename(common) !== '.git') return null;
  return path.dirname(common);
}

const expand = (p: string) => (p === '~' || p.startsWith('~/') ? path.join(homedir(), p.slice(1)) : p);

/**
 * Whether git will skip the hooks in `worktree`, and why: `core.hooksPath` names a folder that
 * isn't there, or husky 4 to 8's `_` helper folder is missing beside its hooks. Null when hooks run
 * (or none are set up). `mainRoot` defaults to the repository's main checkout.
 */
export async function hooksProblem(worktree: string, mainRoot?: string | null): Promise<HooksProblem | null> {
  const configured = await configuredHooksPath(worktree);
  if (!configured) return null;
  const hooksPath = expand(configured);
  if (path.isAbsolute(hooksPath)) return existsSync(hooksPath) ? null : { path: configured, from: null };
  const main = mainRoot === undefined ? await mainCheckoutOf(worktree) : mainRoot;
  const here = path.join(worktree, hooksPath);
  const there = main && path.resolve(main) !== path.resolve(worktree) ? path.join(main, hooksPath) : null;
  if (!existsSync(here)) return { path: configured, from: there && existsSync(there) ? there : null };
  // husky 4 to 8: hooks in .husky/ source .husky/_/husky.sh, which is gitignored.
  if (there && existsSync(path.join(there, '_')) && !existsSync(path.join(here, '_')))
    return { path: path.join(configured, '_'), from: path.join(there, '_') };
  return null;
}

/** Throws when any folder on the way from `root` to `rel` is a link: nothing is written through one. */
async function noLinksOnTheWay(root: string, rel: string): Promise<void> {
  let at = root;
  for (const part of rel.split(/[/\\]+/).filter(Boolean)) {
    if (part === '..') throw new Error(`${rel} leaves the space.`);
    at = path.join(at, part);
    const info = await lstat(at).catch(() => null);
    if (!info) return;
    if (info.isSymbolicLink()) throw new Error(`${rel} goes through a link, so Strukt won't write there.`);
  }
}

/**
 * Copies the missing hooks folder from the main checkout into the space, as it is there. Runs
 * nothing. Returns false when there is nothing to copy from.
 */
export async function copyHooksFolder(worktree: string, problem: HooksProblem): Promise<boolean> {
  if (!problem.from || path.isAbsolute(expand(problem.path))) return false;
  await noLinksOnTheWay(worktree, problem.path);
  const to = path.join(worktree, problem.path);
  await cp(problem.from, to, { recursive: true, force: false, errorOnExist: false, verbatimSymlinks: true });
  return true;
}
