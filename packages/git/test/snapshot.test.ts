import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { deleteRefs, git, readCommitFile, resolveRef, snapshotWorktree, turnRef } from '../src';

const ident = ['-c', 'user.name=t', '-c', 'user.email=t@t'];
let tmp: string;
beforeEach(async () => {
  tmp = await mkdtemp(path.join(os.tmpdir(), 'strukt-snap-test-'));
  await git(['init', '-q', '-b', 'main', tmp], { cwd: tmp });
});
afterEach(() => rm(tmp, { recursive: true, force: true }));

describe('worktree snapshots', () => {
  it('saves tracked, changed and new files without touching HEAD or the index', async () => {
    await writeFile(path.join(tmp, 'p.ts'), 'a\nb\n');
    await git(['add', '.'], { cwd: tmp });
    await git([...ident, 'commit', '-qm', 'i'], { cwd: tmp });
    await writeFile(path.join(tmp, 'p.ts'), 'a\nB\n');
    await writeFile(path.join(tmp, 'new.ts'), 'n\n');
    const before = await git(['status', '--porcelain'], { cwd: tmp });
    const commit = await snapshotWorktree(tmp, turnRef('trn_1', 'before'));
    expect(await resolveRef(tmp, turnRef('trn_1', 'before'))).toBe(commit);
    expect(await readCommitFile(tmp, commit, 'p.ts')).toEqual({ exists: true, text: 'a\nB\n' });
    expect(await readCommitFile(tmp, commit, 'new.ts')).toEqual({ exists: true, text: 'n\n' });
    expect(await readCommitFile(tmp, commit, 'gone.ts')).toEqual({ exists: false, text: '' });
    expect(await git(['status', '--porcelain'], { cwd: tmp })).toBe(before);
    await deleteRefs(tmp, 'refs/strukt/turns/');
    expect(await resolveRef(tmp, turnRef('trn_1', 'before'))).toBeUndefined();
  });

  it('works in a repo with no commits yet', async () => {
    await writeFile(path.join(tmp, 'a.txt'), 'x\n');
    const commit = await snapshotWorktree(tmp, turnRef('trn_2', 'after'));
    expect(await readCommitFile(tmp, commit, 'a.txt')).toEqual({ exists: true, text: 'x\n' });
  });

  it('refuses a turn id that is not one', () => {
    expect(() => turnRef('../x', 'before')).toThrow();
  });
});
