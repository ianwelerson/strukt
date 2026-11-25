/**
 * Spaces for release checks: a worktree on its own branch, made the way Strukt makes a space's
 * (`addWorktree`, then `.strukt/local/` kept out of git). Everything lives in one temporary
 * folder that the check removes when it ends.
 */
import { addWorktree, excludeStruktLocal, git } from '@strukt/git';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

export interface Space {
  /** The repo the space's worktree belongs to. */
  repo: string;
  /** The worktree. */
  path: string;
  branch: string;
}

/** Who commits in a check's repo. */
const IDENTITY = {
  GIT_AUTHOR_NAME: 'Strukt release check',
  GIT_AUTHOR_EMAIL: 'release-check@strukt.invalid',
  GIT_COMMITTER_NAME: 'Strukt release check',
  GIT_COMMITTER_EMAIL: 'release-check@strukt.invalid',
};

/** A temporary folder for one check, and a way to remove it. */
export async function workFolder(): Promise<{ dir: string; remove: () => Promise<void> }> {
  const dir = await mkdtemp(path.join(tmpdir(), 'strukt-check-'));
  return { dir, remove: () => rm(dir, { recursive: true, force: true }) };
}

/** A small local repo with one commit and a README, for checks that need no remote. */
export async function scratchRepo(root: string, readme: string): Promise<string> {
  const repo = path.join(root, 'repo');
  await git(['init', '--quiet', '--initial-branch=main', repo], { cwd: root });
  await writeFile(path.join(repo, 'README.md'), readme);
  await git(['add', 'README.md'], { cwd: repo });
  await git(['commit', '--quiet', '-m', 'Release check'], { cwd: repo, env: IDENTITY });
  return repo;
}

/** Makes a space: a worktree of `repo` on a new branch from `base`. */
export async function makeSpace(repo: string, root: string, branch: string, base = 'HEAD'): Promise<Space> {
  const worktree = path.join(root, 'spaces', branch.replace(/[^a-zA-Z0-9._-]/g, '-'));
  await addWorktree(repo, { path: worktree, branch, base });
  await excludeStruktLocal(worktree);
  return { repo, path: worktree, branch };
}

/**
 * Git environment that sends a token as an HTTP header, so it never appears in a URL, an argument
 * or the repo's config.
 */
export function tokenEnv(token: string | undefined): Record<string, string> {
  if (!token) return {};
  return {
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: 'http.extraHeader',
    GIT_CONFIG_VALUE_0: `Authorization: Basic ${Buffer.from(`x-access-token:${token}`).toString('base64')}`,
  };
}

/** A shallow clone of one branch. */
export async function shallowClone(
  url: string,
  root: string,
  branch: string,
  env: Record<string, string> = {},
): Promise<string> {
  const repo = path.join(root, 'clone');
  await git(['clone', '--quiet', '--depth=1', '--single-branch', '--branch', branch, '--', url, repo], {
    cwd: root,
    env,
  });
  return repo;
}

/** Commits nothing but a message on the space's branch. */
export async function emptyCommit(space: Space, message: string): Promise<void> {
  await git(['commit', '--quiet', '--allow-empty', '-m', message], { cwd: space.path, env: IDENTITY });
}

export async function pushBranch(space: Space, env: Record<string, string> = {}): Promise<void> {
  await git(['push', '--quiet', 'origin', `HEAD:refs/heads/${space.branch}`], { cwd: space.path, env });
}

export async function deleteRemoteBranch(space: Space, env: Record<string, string> = {}): Promise<void> {
  await git(['push', '--quiet', 'origin', '--delete', space.branch], { cwd: space.path, env });
}
