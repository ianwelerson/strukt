import { openDatabase, type Database } from '@strukt/db';
import { git } from '@strukt/git';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createCore, pushTools, type ApprovalRequest, type ChecksRunner, type Core } from '../src';

let base: string;
let database: Database;
let core: Core;
let remote: string;
let repo: string;
let worktree: string;
let spaceId: string;
let outcome: 'passed' | 'failed' = 'passed';
let runs = 0;
const runner: ChecksRunner = async (req) => {
  runs++;
  return {
    status: outcome,
    rewrote: [],
    commands: req.commands.map((command) => ({
      command,
      status: outcome,
      exitCode: outcome === 'passed' ? 0 : 1,
      durationMs: 1,
      tail: outcome === 'passed' ? 'ok' : 'FAIL src/a.test.ts',
    })),
  };
};

const env = {
  HOME: '',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'T',
  GIT_AUTHOR_EMAIL: 't@example.invalid',
  GIT_COMMITTER_NAME: 'T',
  GIT_COMMITTER_EMAIL: 't@example.invalid',
};
const run = (cwd: string, ...args: string[]) => git(args, { cwd, env: { ...env, HOME: base } });
const head = async (cwd: string) => (await run(cwd, 'rev-parse', 'HEAD')).trim();
const remoteSha = async (branch: string) =>
  (await run(remote, 'rev-parse', '--verify', '--quiet', `refs/heads/${branch}`).catch(() => '')).trim();

beforeEach(async () => {
  base = realpathSync(mkdtempSync(path.join(tmpdir(), 'strukt-push-')));
  // The daemon's own environment must not steer git either.
  process.env.HOME_BEFORE_PUSH_TEST = process.env.HOME;
  process.env.HOME = base;
  process.env.GIT_CONFIG_NOSYSTEM = '1';
  remote = path.join(base, 'remote.git');
  repo = path.join(base, 'repo');
  worktree = path.join(base, 'spaces', 'feat-x');
  mkdirSync(repo);
  await run(base, 'init', '-q', '--bare', '-b', 'main', remote);
  await run(repo, 'init', '-q', '-b', 'main');
  writeFileSync(path.join(repo, 'a.txt'), 'a');
  await run(repo, 'add', '.');
  await run(repo, 'commit', '-qm', 'init');
  await run(repo, 'remote', 'add', 'origin', remote);
  await run(repo, 'push', '-q', 'origin', 'main');
  await run(repo, 'worktree', 'add', '-q', '-b', 'feat-x', worktree);

  database = openDatabase({ file: ':memory:' });
  core = createCore(database, { checksRunner: (req) => runner(req) });
  const project = core.projects.create({ repoPath: repo, name: 'web', remoteUrl: remote });
  core.projects.update({ projectId: project.id, commands: { checks: 'pnpm test' } });
  spaceId = core.spaces.create({
    projectId: project.id,
    title: 'X',
    branch: 'feat-x',
    base: 'main',
    worktreePath: worktree,
  }).id;
  writeFileSync(path.join(worktree, 'b.txt'), 'b');
  await run(worktree, 'add', '.');
  await run(worktree, 'commit', '-qm', 'add b');
});

afterEach(async () => {
  await core?.shutdown();
  database?.close();
  process.env.HOME = process.env.HOME_BEFORE_PUSH_TEST;
  delete process.env.HOME_BEFORE_PUSH_TEST;
  delete process.env.GIT_CONFIG_NOSYSTEM;
  rmSync(base, { recursive: true, force: true });
});

describe("the agent's checks and push tools", () => {
  const asked: ApprovalRequest[] = [];
  let allow = true;
  const tools = () =>
    pushTools(spaceId, {
      spaces: core.spaces,
      checks: core.checks,
      pushes: core.pushes,
      hasChecks: (projectId) => Boolean(core.projects.get(projectId).commands.checks),
      approve: async (r) => {
        asked.push(r);
        return { allow };
      },
    });
  const call = (name: string, args: Record<string, unknown> = {}) =>
    tools()
      .find((t) => t.name === name)!
      .run(args);

  beforeEach(() => {
    outcome = 'passed';
    runs = 0;
    asked.length = 0;
    allow = true;
  });

  it("run_checks runs Strukt's own checks on the commit and records the pass", async () => {
    const sha = await head(worktree);
    const r = await call('run_checks');
    expect(r).toMatchObject({ text: expect.stringContaining(`passed on ${sha.slice(0, 7)}`) });
    expect(r.isError).toBeUndefined();
    expect(core.pushes.lastChecks(spaceId)).toMatchObject({ sha, passed: true });
    expect(runs).toBe(1);
  });

  it('run_checks says what failed and how to go on, and notes uncommitted files', async () => {
    outcome = 'failed';
    writeFileSync(path.join(worktree, 'b.txt'), 'changed');
    const r = await call('run_checks');
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/pnpm test failed with exit code 1/);
    expect(r.text).toMatch(/call run_checks again/);
    expect(r.text).toMatch(/1 uncommitted file is not part of it/);
  });

  it('push_branch runs the checks when needed, asks you, then pushes', async () => {
    const sha = await head(worktree);
    const r = await call('push_branch');
    expect(r).toMatchObject({ text: `Pushed feat-x at ${sha.slice(0, 7)}.` });
    expect(asked[0]).toMatchObject({ title: 'Push feat-x?' });
    expect(await remoteSha('feat-x')).toBe(sha);
    // A pass already on the commit is used as it is.
    await call('push_branch');
    expect(runs).toBe(1);
  });

  it('push_branch pushes only the commit you were asked about', async () => {
    const shown = await head(worktree);
    const moved = pushTools(spaceId, {
      spaces: core.spaces,
      checks: core.checks,
      pushes: core.pushes,
      hasChecks: () => true,
      approve: async () => {
        // While the card waits, the branch moves and the new commit gets a passing run.
        await run(worktree, 'commit', '--allow-empty', '-qm', 'later');
        await core.checks.run({ spaceId });
        return { allow: true };
      },
    });
    const r = await moved.find((t) => t.name === 'push_branch')!.run({});
    expect(r.text).toMatch(/moved to .* after the push of .* was approved. Nothing was pushed/);
    expect(await remoteSha('feat-x')).toBe('');
    expect(shown).not.toBe(await head(worktree));
  });

  it('push_branch pushes nothing when the checks fail or you decline', async () => {
    outcome = 'failed';
    const failed = await call('push_branch');
    expect(failed.isError).toBe(true);
    expect(failed.text).toMatch(/Nothing was pushed/);
    expect(asked).toHaveLength(0);
    outcome = 'passed';
    await run(worktree, 'commit', '--allow-empty', '-qm', 'fix');
    allow = false;
    expect((await call('push_branch')).text).toMatch(/Not pushed. The user declined/);
    expect(await remoteSha('feat-x')).toBe('');
  });

  it('a project with no checks hands the push to you', async () => {
    core.projects.update({ projectId: core.projects.list()[0]!.id, commands: { checks: '' } });
    const r = await call('push_branch');
    expect(r).toMatchObject({ isError: true, text: expect.stringMatching(/No checks set/) });
    expect((await call('run_checks')).text).toMatch(/No checks set/);
    expect(await remoteSha('feat-x')).toBe('');
  });
});
