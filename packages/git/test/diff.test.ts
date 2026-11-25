import { mkdtemp, rm, writeFile, unlink } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { changedFiles, diffBase, fileDiff, git } from '../src';

let tmp: string;
let repo: string;
const ident = {
  GIT_AUTHOR_NAME: 't',
  GIT_AUTHOR_EMAIL: 't@t',
  GIT_COMMITTER_NAME: 't',
  GIT_COMMITTER_EMAIL: 't@t',
};

async function commit(file: string, content: string, msg: string) {
  await writeFile(path.join(repo, file), content);
  await git(['add', file], { cwd: repo });
  await git(['commit', '-q', '-m', msg], { cwd: repo, env: ident });
}

beforeEach(async () => {
  tmp = await mkdtemp(path.join(os.tmpdir(), 'strukt-diff-'));
  repo = path.join(tmp, 'repo');
  await git(['init', '-q', '-b', 'main', repo], { cwd: tmp });
  await commit('a.ts', 'one\ntwo\n', 'init');
  await commit('gone.ts', 'x\n', 'gone');
  await git(['checkout', '-q', '-b', 'work'], { cwd: repo });
});

afterEach(async () => {
  await rm(tmp, { recursive: true, force: true });
});

describe('changed files', () => {
  it('lists committed, uncommitted, deleted and untracked changes against the base', async () => {
    await commit('b.ts', 'new\n', 'add b');
    await writeFile(path.join(repo, 'a.ts'), 'one\n2\nthree\n');
    await unlink(path.join(repo, 'gone.ts'));
    await writeFile(path.join(repo, 'new file.md'), 'hello\nworld\n');
    expect(await changedFiles(repo, 'main')).toEqual([
      { path: 'a.ts', added: 2, deleted: 1, status: 'modified' },
      { path: 'b.ts', added: 1, deleted: 0, status: 'added' },
      { path: 'gone.ts', added: 0, deleted: 1, status: 'deleted' },
      { path: 'new file.md', added: 2, deleted: 0, status: 'untracked' },
    ]);
  });

  it('diffs one listed file and nothing else', async () => {
    await writeFile(path.join(repo, 'a.ts'), 'one\n2\n');
    await writeFile(path.join(repo, 'fresh.ts'), 'hi\n');
    expect(await fileDiff(repo, 'main', 'a.ts')).toContain('-two\n+2');
    expect(await fileDiff(repo, 'main', 'fresh.ts')).toContain('+hi');
    expect(await fileDiff(repo, 'main', '../outside')).toBe('');
  });

  it('falls back to HEAD when the base is unknown', async () => {
    expect(await diffBase(repo, 'no-such-branch')).toBe('HEAD');
  });

  it('treats everything as new in a repo with no commits', async () => {
    const fresh = path.join(tmp, 'fresh');
    await git(['init', '-q', '-b', 'main', fresh], { cwd: tmp });
    await writeFile(path.join(fresh, 'a.ts'), 'x\n');
    expect(await changedFiles(fresh, 'main')).toEqual([
      { path: 'a.ts', added: 1, deleted: 0, status: 'untracked' },
    ]);
  });
});
