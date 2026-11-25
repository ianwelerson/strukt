import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { git, isAncestor, listBranches, resolveRef } from '../src';

let tmp: string;
let repo: string;
const env = {
  GIT_AUTHOR_NAME: 't',
  GIT_AUTHOR_EMAIL: 't@t',
  GIT_COMMITTER_NAME: 't',
  GIT_COMMITTER_EMAIL: 't@t',
};

beforeEach(async () => {
  tmp = await mkdtemp(path.join(os.tmpdir(), 'strukt-br-'));
  repo = path.join(tmp, 'r');
  await git(['init', '-q', '-b', 'main', repo], { cwd: tmp });
  await git(['commit', '-q', '--allow-empty', '-m', 'one'], { cwd: repo, env });
});
afterEach(async () => {
  await rm(tmp, { recursive: true, force: true });
});

describe('branches', () => {
  it('lists local branches and origin-only ones once', async () => {
    const head = (await git(['rev-parse', 'HEAD'], { cwd: repo })).trim();
    await git(['branch', 'staging'], { cwd: repo });
    await git(['update-ref', 'refs/remotes/origin/staging', head], { cwd: repo });
    await git(['update-ref', 'refs/remotes/origin/release/1', head], { cwd: repo });
    await git(['symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/staging'], { cwd: repo });
    expect(await listBranches(repo)).toEqual([
      { name: 'main', remote: false },
      { name: 'staging', remote: false },
      { name: 'release/1', remote: true },
    ]);
  });

  it('resolves refs and tells merged commits apart', async () => {
    const one = await resolveRef(repo, 'main');
    await git(['commit', '-q', '--allow-empty', '-m', 'two'], { cwd: repo, env });
    const two = await resolveRef(repo, 'main');
    expect(one).toMatch(/^[0-9a-f]{40}$/);
    expect(await isAncestor(repo, one!, two!)).toBe(true);
    expect(await isAncestor(repo, two!, one!)).toBe(false);
    expect(await resolveRef(repo, 'nope')).toBeUndefined();
    expect(await resolveRef(repo, '--all')).toBeUndefined();
    expect(await isAncestor(repo, '--help', 'main')).toBe(false);
  });
});
