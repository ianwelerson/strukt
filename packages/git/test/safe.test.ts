import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { addWorktree, createCheckpoint, git } from '../src';

let tmp: string;
let repo: string;
const env = {
  GIT_AUTHOR_NAME: 't',
  GIT_AUTHOR_EMAIL: 't@t',
  GIT_COMMITTER_NAME: 't',
  GIT_COMMITTER_EMAIL: 't@t',
};

beforeEach(async () => {
  tmp = await mkdtemp(path.join(os.tmpdir(), 'strukt-safe-'));
  repo = path.join(tmp, 'r');
  await git(['init', '-q', '-b', 'main', repo], { cwd: tmp });
  writeFileSync(path.join(repo, 'a.txt'), 'a');
  await git(['add', '.'], { cwd: repo });
  await git(['commit', '-qm', 'one'], { cwd: repo, env });
});
afterEach(async () => {
  delete process.env.GIT_DIR;
  await rm(tmp, { recursive: true, force: true });
});

describe("Strukt's own git", () => {
  it("never runs a repository's hooks or fsmonitor, wherever its config points them", async () => {
    const marker = path.join(tmp, 'ran');
    const hooks = path.join(tmp, 'hooks');
    mkdirSync(hooks);
    const script = `#!/bin/sh\ntouch "${marker}"\n`;
    for (const h of ['pre-commit', 'post-commit', 'post-checkout', 'reference-transaction', 'fsmonitor']) {
      writeFileSync(path.join(hooks, h), script);
      chmodSync(path.join(hooks, h), 0o755);
    }
    await git(['config', 'core.hooksPath', hooks], { cwd: repo });
    await git(['config', 'core.fsmonitor', path.join(hooks, 'fsmonitor')], { cwd: repo });

    await git(['status'], { cwd: repo });
    await git(['commit', '-q', '--allow-empty', '-m', 'two'], { cwd: repo, env });
    const space = path.join(tmp, 'space');
    await addWorktree(repo, { path: space, branch: 'feat', base: 'main' });
    writeFileSync(path.join(space, 'b.txt'), 'b');
    await createCheckpoint(space, 'cp1');
    expect(existsSync(marker)).toBe(false);
    // Control: plain git runs them.
    execFileSync('git', ['commit', '-q', '--allow-empty', '-m', 'three'], {
      cwd: repo,
      env: { ...process.env, ...env },
    });
    expect(existsSync(marker)).toBe(true);
  });

  it('ignores GIT_* variables in the daemon environment', async () => {
    process.env.GIT_DIR = path.join(tmp, 'nowhere');
    expect((await git(['rev-parse', '--show-toplevel'], { cwd: repo })).trim()).toContain('r');
  });

  // A read such as `git status` refreshes the index and writes it back under index.lock when
  // it may; an agent committing at that moment then fails with "index.lock: File exists".
  it('reads without taking the index lock, so it never blocks a commit in the same worktree', async () => {
    const index = path.join(repo, '.git', 'index');
    // The file looks changed to git (new mtime, same content): a status would rewrite the index.
    const later = new Date(Date.now() + 60_000);
    utimesSync(path.join(repo, 'a.txt'), later, later);
    const before = readFileSync(index);
    expect(await git(['status', '--porcelain'], { cwd: repo })).toBe('');
    expect(readFileSync(index).equals(before)).toBe(true);
    // Git as an agent runs it does rewrite it, so the check above means something.
    execFileSync('git', ['status', '--porcelain'], { cwd: repo, env: { ...process.env, ...env } });
    expect(readFileSync(index).equals(before)).toBe(false);
  });
});
