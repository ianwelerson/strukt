import { openDatabase, repos, type Database } from '@strukt/db';
import { git } from '@strukt/git';
import { StruktError } from '@strukt/shared';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createCore, createPushes, type Core } from '../src';

let base: string;
let database: Database;
let core: Core;
let remote: string;
let repo: string;
let worktree: string;
let spaceId: string;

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

async function failure(p: Promise<unknown>): Promise<StruktError> {
  try {
    await p;
  } catch (e) {
    if (e instanceof StruktError) return e;
    throw e;
  }
  throw new Error('expected the push to be refused');
}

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
  core = createCore(database);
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

describe('pushes through Strukt', () => {
  it('pushes the space branch once checks passed on that exact commit', async () => {
    const sha = await head(worktree);
    core.pushes.recordChecks(spaceId, { sha, passed: true, summary: 'pnpm test' });
    const result = await core.pushes.push({ spaceId });
    expect(result).toMatchObject({ sha, branch: 'feat-x', forced: false });
    expect(await remoteSha('feat-x')).toBe(sha);
    expect(database.events.last(['space.pushed'])?.data).toMatchObject({ sha, branch: 'feat-x' });
  });

  it('refuses when checks never ran, failed, or ran on another commit', async () => {
    expect((await failure(core.pushes.push({ spaceId }))).message).toMatch(/haven't run on/);
    const first = await head(worktree);
    core.pushes.recordChecks(spaceId, { sha: first, passed: false });
    expect((await failure(core.pushes.push({ spaceId }))).message).toMatch(/failed on/);
    core.pushes.recordChecks(spaceId, { sha: first, passed: true });
    // A commit made after the checks isn't covered by them.
    await run(worktree, 'commit', '--allow-empty', '-qm', 'wip');
    expect((await failure(core.pushes.push({ spaceId }))).message).toMatch(/haven't run on/);
    expect(await remoteSha('feat-x')).toBe('');
  });

  it('only pushes the space’s own branch', async () => {
    core.pushes.recordChecks(spaceId, { sha: await head(worktree), passed: true });
    await run(worktree, 'switch', '-q', '-c', 'other');
    core.pushes.recordChecks(spaceId, { sha: await head(worktree), passed: true });
    expect((await failure(core.pushes.push({ spaceId }))).message).toMatch(/on other, not its branch/);
    const main = core.spaces.create({
      projectId: core.projects.list()[0]!.id,
      title: 'bad',
      branch: 'release/2',
      base: 'main',
      worktreePath: worktree,
    });
    expect((await failure(core.pushes.push({ spaceId: main.id }))).message).toMatch(/protected/);
  });

  it('refuses a repo whose config redirects the push or runs programs, and never runs its hooks', async () => {
    const sha = await head(worktree);
    core.pushes.recordChecks(spaceId, { sha, passed: true });
    const marker = path.join(base, 'hook-ran');
    const hooks = path.join(base, 'evil-hooks');
    mkdirSync(hooks);
    writeFileSync(path.join(hooks, 'pre-push'), `#!/bin/sh\ntouch "${marker}"\n`);
    chmodSync(path.join(hooks, 'pre-push'), 0o755);
    await run(repo, 'config', 'core.hooksPath', hooks);
    await run(repo, 'config', 'core.fsmonitor', `${hooks}/pre-push`);
    await core.pushes.push({ spaceId });
    expect(existsSync(marker)).toBe(false);

    for (const [key, value] of [
      ['core.sshCommand', `${hooks}/pre-push`],
      [`url.${path.join(base, 'elsewhere.git')}.pushInsteadOf`, remote],
      ['credential.helper', `!${hooks}/pre-push`],
      ['remote.origin.receivepack', `${hooks}/pre-push`],
    ] as const) {
      await run(repo, 'config', key, value);
      const e = await failure(core.pushes.push({ spaceId }));
      expect(e.message).toMatch(/git config sets/);
      await run(repo, 'config', '--unset-all', key);
    }
    expect(existsSync(marker)).toBe(false);
  });

  it('refuses when origin no longer points at the project remote', async () => {
    core.pushes.recordChecks(spaceId, { sha: await head(worktree), passed: true });
    await run(repo, 'remote', 'set-url', 'origin', path.join(base, 'elsewhere.git'));
    expect((await failure(core.pushes.push({ spaceId }))).message).toMatch(/not the project's remote/);
  });

  it('force pushes only with a lease on what the remote has', async () => {
    let sha = await head(worktree);
    core.pushes.recordChecks(spaceId, { sha, passed: true });
    await core.pushes.push({ spaceId });
    await run(worktree, 'commit', '--amend', '-qm', 'add b (amended)');
    sha = await head(worktree);
    core.pushes.recordChecks(spaceId, { sha, passed: true });
    expect((await failure(core.pushes.push({ spaceId }))).message).toMatch(/didn't go through/);
    const result = await core.pushes.push({ spaceId, force: true });
    expect(result.forced).toBe(true);
    expect(await remoteSha('feat-x')).toBe(sha);
  });

  it('signs in over https with the code host sign-in, and never for other remotes', async () => {
    const asked: string[] = [];
    const pushes = createPushes(database, core.spaces, {
      signIn: async (url) => {
        asked.push(url);
        return { username: 'x-access-token', password: 'tok' };
      },
    });
    const sha = await head(worktree);
    pushes.recordChecks(spaceId, { sha, passed: true });
    await pushes.push({ spaceId });
    expect(asked).toEqual([]);
    expect(await remoteSha('feat-x')).toBe(sha);

    // An https remote nobody answers on: the sign-in is asked for that address.
    const https = 'https://127.0.0.1:1/acme/web.git';
    await run(repo, 'remote', 'set-url', 'origin', https);
    database.db.update(repos).set({ remoteUrl: https }).run();
    const e = await failure(pushes.push({ spaceId }));
    expect(asked).toEqual([https]);
    expect(e.code).toBe('UNAVAILABLE');
  });

  it('with no checks, pushes only when you ask (ADR 0007, 9 November 2026)', async () => {
    const projectId = core.spaces.get(spaceId).projectId;
    core.projects.update({ projectId, commands: { checks: '' } });
    const e = await failure(core.pushes.push({ spaceId }));
    expect(e.message).toMatch(/^No checks set for this project, so Strukt doesn't push or open a PR/);
    expect(e.details).toEqual({ reason: 'no_checks' });
    expect(await remoteSha('feat-x')).toBe('');
    const sha = await head(worktree);
    expect(await core.pushes.push({ spaceId }, 'you')).toMatchObject({ sha, forced: false });
    expect(await remoteSha('feat-x')).toBe(sha);
    expect(database.events.last(['space.pushed'])?.data).toMatchObject({ sha, withoutChecks: true });
  });

  it('only records checks against a full commit id', () => {
    expect(() => core.pushes.recordChecks(spaceId, { sha: 'abc', passed: true })).toThrow(/full commit id/);
  });
});
