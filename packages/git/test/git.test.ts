import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  addWorktree,
  branchExists,
  branchNameFor,
  createCheckpoint,
  excludeFromGit,
  excludeStruktLocal,
  fetchBranch,
  git,
  GitError,
  isValidBranchName,
  listWorktrees,
  parseWorktrees,
  remoteBranchExists,
  removeWorktree,
  repoInfo,
  restoreCheckpoint,
} from '../src';

let tmp: string;
let repo: string;
const ident = {
  GIT_AUTHOR_NAME: 't',
  GIT_AUTHOR_EMAIL: 't@t',
  GIT_COMMITTER_NAME: 't',
  GIT_COMMITTER_EMAIL: 't@t',
};

async function commit(dir: string, file: string, content: string, msg: string) {
  await writeFile(path.join(dir, file), content);
  await git(['add', file], { cwd: dir });
  await git(['commit', '-q', '-m', msg], { cwd: dir, env: ident });
}

beforeEach(async () => {
  tmp = await mkdtemp(path.join(os.tmpdir(), 'strukt-git-'));
  repo = path.join(tmp, 'repo');
  await git(['init', '-q', '-b', 'main', repo], { cwd: tmp });
  await commit(repo, 'README.md', '# app\n', 'init');
});

afterEach(async () => {
  await rm(tmp, { recursive: true, force: true });
});

describe('repo', () => {
  it('describes a repository and rejects a plain folder', async () => {
    const info = await repoInfo(repo);
    expect(info?.defaultBranch).toBe('main');
    expect(info?.currentBranch).toBe('main');
    expect(await repoInfo(tmp)).toBeUndefined();
  });

  it('validates branch names, including option-like ones', async () => {
    expect(await isValidBranchName(repo, 'hbr-12-yearly-price')).toBe(true);
    expect(await isValidBranchName(repo, '--upload-pack=touch /tmp/x')).toBe(false);
    expect(await isValidBranchName(repo, 'a..b')).toBe(false);
    expect(await isValidBranchName(repo, '')).toBe(false);
  });

  it('makes readable, safe branch names', () => {
    expect(branchNameFor('Yearly price shown as monthly', 'HBR-12')).toBe(
      'hbr-12-yearly-price-shown-as-monthly',
    );
    expect(branchNameFor('Fix: crash on "save"; rm -rf ~')).toBe('fix-crash-on-save-rm');
    expect(branchNameFor('Café à la carte')).toBe('cafe-a-la-carte');
    expect(branchNameFor('!!!')).toBe('space');
  });

  it('fetches only the branch a space needs', async () => {
    const origin = path.join(tmp, 'origin.git');
    await git(['clone', '-q', '--bare', repo, origin], { cwd: tmp });
    const clone = path.join(tmp, 'clone');
    await git(['clone', '-q', origin, clone], { cwd: tmp });
    await git(['branch', 'feature'], { cwd: repo });
    await git(['push', '-q', origin, 'feature'], { cwd: repo });
    expect(await remoteBranchExists(clone, 'feature')).toBe(false);
    await fetchBranch(clone, 'feature');
    expect(await remoteBranchExists(clone, 'feature')).toBe(true);
  });

  it('reports git failures with the command and stderr', async () => {
    const err = await git(['checkout', 'no-such-branch'], { cwd: repo }).catch((e) => e);
    expect(err).toBeInstanceOf(GitError);
    expect((err as GitError).stderr).toMatch(/no-such-branch/);
  });
});

describe('worktrees', () => {
  it('creates a space on a new branch from a base, and lists it', async () => {
    const wt = path.join(tmp, 'spaces', 'pricing');
    const { reused } = await addWorktree(repo, { path: wt, branch: 'pricing-toggle', base: 'main' });
    expect(reused).toBe(false);
    expect(await branchExists(repo, 'pricing-toggle')).toBe(true);
    const list = await listWorktrees(repo);
    expect(list.map((w) => w.branch)).toEqual(['main', 'pricing-toggle']);
  });

  it('reuses an existing branch without moving it', async () => {
    await git(['branch', 'existing'], { cwd: repo });
    await commit(repo, 'b.txt', 'b', 'second');
    const wt = path.join(tmp, 'spaces', 'existing');
    const { reused } = await addWorktree(repo, { path: wt, branch: 'existing', base: 'main' });
    expect(reused).toBe(true);
    expect(existsSync(path.join(wt, 'b.txt'))).toBe(false);
  });

  it('refuses a branch name that could be read as an option', async () => {
    await expect(
      addWorktree(repo, { path: path.join(tmp, 'x'), branch: '--detach', base: 'main' }),
    ).rejects.toThrow(/Not a valid branch name/);
  });

  it('keeps .strukt/ out of git status', async () => {
    const wt = path.join(tmp, 'spaces', 'notes');
    await addWorktree(repo, { path: wt, branch: 'notes', base: 'main' });
    await excludeFromGit(wt, '.strukt/');
    await excludeFromGit(wt, '.strukt/');
    await writeFile(path.join(wt, '.strukt-probe'), 'x');
    await rm(path.join(wt, '.strukt-probe'));
    await import('node:fs/promises').then((fs) => fs.mkdir(path.join(wt, '.strukt'), { recursive: true }));
    await writeFile(path.join(wt, '.strukt', 'brief.md'), 'brief');
    expect((await git(['status', '--porcelain'], { cwd: wt })).trim()).toBe('');
  });

  it("keeps a space's notes local but lets the project's shared .strukt/ config be committed", async () => {
    const wt = path.join(tmp, 'spaces', 'shared');
    await addWorktree(repo, { path: wt, branch: 'shared', base: 'main' });
    await excludeFromGit(wt, '.strukt/');
    await excludeStruktLocal(wt);
    await excludeStruktLocal(wt);
    const fs = await import('node:fs/promises');
    await fs.mkdir(path.join(wt, '.strukt', 'workflows'), { recursive: true });
    await writeFile(path.join(wt, '.strukt', 'brief.md'), 'brief');
    await writeFile(path.join(wt, '.strukt', 'ticket.md'), 'ticket');
    await writeFile(path.join(wt, '.strukt', 'settings.json'), '{}');
    await writeFile(path.join(wt, '.strukt', 'workflows', 'quick.yaml'), 'name: Quick');
    const status = (await git(['status', '--porcelain', '-uall'], { cwd: wt })).trim().split('\n').sort();
    expect(status).toEqual(['?? .strukt/settings.json', '?? .strukt/workflows/quick.yaml']);
  });

  it('parses porcelain output with detached and locked worktrees', () => {
    const parsed = parseWorktrees(
      'worktree /a\nHEAD 111\nbranch refs/heads/main\n\nworktree /b\nHEAD 222\ndetached\nlocked reason\n',
    );
    expect(parsed).toEqual([
      { path: '/a', head: '111', branch: 'main', locked: false, prunable: false },
      { path: '/b', head: '222', locked: true, prunable: false },
    ]);
  });
});

describe('archive and restore', () => {
  it('keeps uncommitted and untracked work through a checkpoint', async () => {
    const wt = path.join(tmp, 'spaces', 'wip');
    await addWorktree(repo, { path: wt, branch: 'wip', base: 'main' });
    await writeFile(path.join(wt, 'README.md'), '# app\nedited\n');
    await writeFile(path.join(wt, 'new-file.ts'), 'export const x = 1;\n');
    const headBefore = (await git(['rev-parse', 'HEAD'], { cwd: wt })).trim();

    // Archive: checkpoint, then remove the folder.
    await createCheckpoint(wt, 'wip');
    expect((await git(['rev-parse', 'HEAD'], { cwd: wt })).trim()).toBe(headBefore);
    await removeWorktree(repo, wt, { force: true });
    expect(existsSync(wt)).toBe(false);

    // Restore: same branch, then the checkpoint's files as uncommitted changes.
    await addWorktree(repo, { path: wt, branch: 'wip', base: 'main' });
    await restoreCheckpoint(wt, 'wip');
    expect(await readFile(path.join(wt, 'README.md'), 'utf8')).toBe('# app\nedited\n');
    expect(await readFile(path.join(wt, 'new-file.ts'), 'utf8')).toBe('export const x = 1;\n');
    expect((await git(['rev-parse', 'HEAD'], { cwd: wt })).trim()).toBe(headBefore);
    const status = await git(['status', '--porcelain'], { cwd: wt });
    expect(status).toContain(' M README.md');
    expect(status).toContain('?? new-file.ts');
  });
});
