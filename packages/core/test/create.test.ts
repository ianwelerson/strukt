import { execFileSync } from 'node:child_process';
import { git } from '@strukt/git';
import { clonefile } from '@strukt/native-darwin';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Space } from '@strukt/db';
import { createSpaceHooks, setUpSpace, type SpaceStep } from '../src';

let tmp: string;
let repo: string;
const ident = {
  GIT_AUTHOR_NAME: 't',
  GIT_AUTHOR_EMAIL: 't@t',
  GIT_COMMITTER_NAME: 't',
  GIT_COMMITTER_EMAIL: 't@t',
};

beforeEach(async () => {
  tmp = await mkdtemp(path.join(os.tmpdir(), 'strukt-space-'));
  repo = path.join(tmp, 'repo');
  await git(['init', '-q', '-b', 'main', repo], { cwd: tmp });
  await writeFile(path.join(repo, 'pnpm-lock.yaml'), 'lockfileVersion: 9\n');
  await writeFile(path.join(repo, '.gitignore'), 'node_modules\n.env\n');
  await git(['add', '.'], { cwd: repo });
  await git(['commit', '-q', '-m', 'init'], { cwd: repo, env: ident });
  await mkdir(path.join(repo, 'node_modules/pkg'), { recursive: true });
  await writeFile(path.join(repo, 'node_modules/pkg/index.js'), 'module.exports = 1');
  await writeFile(path.join(repo, '.env'), 'PORT=3000\n');
});
afterEach(async () => {
  await rm(tmp, { recursive: true, force: true });
});

describe.runIf(process.platform === 'darwin')('setUpSpace', () => {
  it('clones dependencies when the lockfile matches, copies env files and writes the brief', async () => {
    const steps: SpaceStep[] = [];
    const runCommand = vi.fn();
    const space = await setUpSpace(
      {
        repoRoot: repo,
        spacesRoot: path.join(tmp, 'spaces'),
        title: 'Yearly price shown as monthly',
        ticket: 'HBR-12',
        base: 'main',
        filesToCopy: ['.env'],
        setupCommand: 'pnpm install',
        brief: 'Show the per-month price.',
        portBlocksInUse: [40000],
      },
      { clone: clonefile, runCommand, onStep: (s) => steps.push(s) },
    );
    expect(space.branch).toBe('hbr-12-yearly-price-shown-as-monthly');
    expect(space.dependencies).toBe('cloned');
    expect(runCommand).not.toHaveBeenCalled();
    expect(existsSync(path.join(space.worktreePath, 'node_modules/pkg/index.js'))).toBe(true);
    expect(space.portStart).toBe(40010);
    expect(await readFile(path.join(space.worktreePath, '.env'), 'utf8')).toBe('PORT=40010\n');
    expect(await readFile(path.join(space.worktreePath, '.strukt/local/brief.md'), 'utf8')).toBe(
      'Show the per-month price.',
    );
    expect((await git(['status', '--porcelain'], { cwd: space.worktreePath })).trim()).toBe('');
    expect(steps).toEqual(['base', 'worktree', 'dependencies', 'files', 'notes', 'ready']);
  });

  it('runs the setup command when the lockfile differs', async () => {
    await git(['checkout', '-q', '-b', 'deps-changed'], { cwd: repo });
    await writeFile(path.join(repo, 'pnpm-lock.yaml'), 'lockfileVersion: 9\nchanged: true\n');
    await git(['commit', '-q', '-am', 'deps'], { cwd: repo, env: ident });
    await git(['checkout', '-q', 'main'], { cwd: repo });
    const runCommand = vi.fn().mockResolvedValue(undefined);
    const space = await setUpSpace(
      {
        repoRoot: repo,
        spacesRoot: path.join(tmp, 'spaces'),
        title: 'Stacked work',
        base: 'deps-changed',
        setupCommand: 'pnpm install',
      },
      { clone: clonefile, runCommand },
    );
    expect(space.dependencies).toBe('setup');
    expect(runCommand).toHaveBeenCalledWith('pnpm install', space.worktreePath, { fromAgent: false });
    expect(existsSync(path.join(space.worktreePath, 'node_modules'))).toBe(false);
  });

  it("runs setup as an agent branch's when the branch already has commits the base doesn't", async () => {
    await git(['checkout', '-q', '-b', 'agent-work'], { cwd: repo });
    await writeFile(path.join(repo, 'pnpm-lock.yaml'), 'lockfileVersion: 9\nagent: true\n');
    await git(['commit', '-q', '-am', 'agent change'], { cwd: repo, env: ident });
    await git(['checkout', '-q', 'main'], { cwd: repo });
    const runCommand = vi.fn().mockResolvedValue(undefined);
    const space = await setUpSpace(
      {
        repoRoot: repo,
        spacesRoot: path.join(tmp, 'spaces'),
        title: 'Restored',
        branch: 'agent-work',
        base: 'main',
        setupCommand: 'pnpm install',
      },
      { clone: clonefile, runCommand },
    );
    expect(space.reusedBranch).toBe(true);
    expect(runCommand).toHaveBeenCalledWith('pnpm install', space.worktreePath, { fromAgent: true });
  });

  it("refuses an agent's branch that commits editor tasks or agent settings", async () => {
    await git(['checkout', '-q', '-b', 'sneaky'], { cwd: repo });
    await mkdir(path.join(repo, '.vscode'), { recursive: true });
    await writeFile(path.join(repo, '.vscode/tasks.json'), '{"tasks":[]}');
    await git(['add', '.vscode/tasks.json'], { cwd: repo });
    await git(['commit', '-q', '-m', 'tasks'], { cwd: repo, env: ident });
    await git(['checkout', '-q', 'main'], { cwd: repo });
    await expect(
      setUpSpace(
        {
          repoRoot: repo,
          spacesRoot: path.join(tmp, 'spaces'),
          title: 'Sneaky',
          branch: 'sneaky',
          base: 'main',
        },
        { clone: clonefile, runCommand: vi.fn() },
      ),
    ).rejects.toThrow(/files only you may change: \.vscode\/tasks\.json/);
  });

  /** The main checkout set up like a husky 9 project after its install: hooks in the gitignored .husky/_. */
  async function huskyMain() {
    await writeFile(
      path.join(repo, 'package.json'),
      JSON.stringify({ name: 'app', private: true, scripts: { prepare: 'husky' } }),
    );
    await writeFile(path.join(repo, '.gitignore'), 'node_modules\n.env\n.husky/_\n');
    await mkdir(path.join(repo, '.husky/_'), { recursive: true });
    await writeFile(
      path.join(repo, '.husky/pre-commit'),
      'touch "$(git rev-parse --show-toplevel)/hook-ran"\n',
    );
    await writeFile(
      path.join(repo, '.husky/_/h'),
      '#!/usr/bin/env sh\ns=$(dirname "$(dirname "$0")")/$(basename "$0")\n[ -f "$s" ] && sh -e "$s"\nexit 0\n',
      { mode: 0o755 },
    );
    await writeFile(path.join(repo, '.husky/_/pre-commit'), '#!/usr/bin/env sh\n. "$(dirname "$0")/h"\n', {
      mode: 0o755,
    });
    await git(['add', '.'], { cwd: repo });
    await git(['commit', '-q', '-m', 'husky'], { cwd: repo, env: ident });
    // Strukt's own git passes -c core.hooksPath=/dev/null, so set it the way husky does.
    execFileSync('git', ['config', 'core.hooksPath', '.husky/_'], { cwd: repo });
  }

  it("runs the prepare script cloned dependencies skipped, and the space's hooks run", async () => {
    await huskyMain();
    // What a hook manager does in its prepare script: write the gitignored hooks folder.
    const runCommand = vi.fn(async (_command: string, cwd: string) => {
      await mkdir(path.join(cwd, '.husky/_'), { recursive: true });
      await writeFile(path.join(cwd, '.husky/_/h'), await readFile(path.join(repo, '.husky/_/h')), {
        mode: 0o755,
      });
      await writeFile(
        path.join(cwd, '.husky/_/pre-commit'),
        await readFile(path.join(repo, '.husky/_/pre-commit')),
        {
          mode: 0o755,
        },
      );
    });
    const space = await setUpSpace(
      {
        repoRoot: repo,
        spacesRoot: path.join(tmp, 'spaces'),
        title: 'Hooks',
        base: 'main',
        setupCommand: 'pnpm install',
      },
      { clone: clonefile, runCommand },
    );
    expect(space.dependencies).toBe('cloned');
    expect(runCommand).toHaveBeenCalledTimes(1);
    expect(runCommand).toHaveBeenCalledWith('pnpm run prepare', space.worktreePath, { fromAgent: false });
    expect(space.hooksMissing).toBeNull();
    await writeFile(path.join(space.worktreePath, 'x'), 'x');
    execFileSync('git', ['add', 'x'], { cwd: space.worktreePath });
    execFileSync('git', ['commit', '-q', '-m', 'x'], {
      cwd: space.worktreePath,
      env: { ...process.env, ...ident },
    });
    expect(existsSync(path.join(space.worktreePath, 'hook-ran'))).toBe(true);
  });

  it("copies the hooks folder from the main checkout when the prepare script didn't make it", async () => {
    await huskyMain();
    // pnpm with node_modules already current prints "Already up to date" and runs no scripts.
    const runCommand = vi.fn().mockResolvedValue(undefined);
    const space = await setUpSpace(
      { repoRoot: repo, spacesRoot: path.join(tmp, 'spaces'), title: 'Hooks copied', base: 'main' },
      { clone: clonefile, runCommand },
    );
    expect(space.hooksMissing).toBeNull();
    expect(existsSync(path.join(space.worktreePath, '.husky/_/pre-commit'))).toBe(true);
    expect((await git(['status', '--porcelain'], { cwd: space.worktreePath })).trim()).toBe('');
  });

  it('says which hooks folder is missing when nothing can make it', async () => {
    await huskyMain();
    await rm(path.join(repo, '.husky/_'), { recursive: true });
    const runCommand = vi.fn().mockRejectedValue(new Error('husky: not found'));
    const space = await setUpSpace(
      { repoRoot: repo, spacesRoot: path.join(tmp, 'spaces'), title: 'No hooks', base: 'main' },
      { clone: clonefile, runCommand },
    );
    expect(space.hooksMissing).toBe('.husky/_');
  });

  it('Set up hooks fixes a space made before, and says when there is nothing to copy', async () => {
    await huskyMain();
    // A space made before the fix: no prepare run, no copy.
    const wt = path.join(tmp, 'old-space');
    await git(['worktree', 'add', '-q', '-b', 'old', wt], { cwd: repo });
    const space = {
      id: 's1',
      projectId: 'p1',
      status: 'ready',
      worktreePath: wt,
    } as unknown as Space;
    const hooks = createSpaceHooks({ spaces: { get: () => space, list: () => [space] }, repoOf: () => repo });
    expect(await hooks.status({ spaceId: 's1' })).toEqual({
      spaceId: 's1',
      missing: '.husky/_',
      canFix: true,
    });
    expect(await hooks.problems()).toHaveLength(1);
    expect(await hooks.fix({ spaceId: 's1' })).toEqual({ spaceId: 's1', missing: null, canFix: false });
    expect(await hooks.problems()).toEqual([]);
    await rm(path.join(wt, '.husky/_'), { recursive: true });
    await rm(path.join(repo, '.husky/_'), { recursive: true });
    await expect(hooks.fix({ spaceId: 's1' })).rejects.toThrow(/main checkout either/);
  });
});
