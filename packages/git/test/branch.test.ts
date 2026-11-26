import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import {
  branchState,
  commitMessages,
  dirtyFiles,
  fileChanges,
  git,
  linesBetween,
  wasForcePushed,
} from '../src';

let tmp: string;
let repo: string;
const ident = {
  GIT_AUTHOR_NAME: 't',
  GIT_AUTHOR_EMAIL: 't@t',
  GIT_COMMITTER_NAME: 't',
  GIT_COMMITTER_EMAIL: 't@t',
};
const run = (args: string[]) => git(args, { cwd: repo, env: ident });

async function commit(file: string, content: string, msg: string) {
  await writeFile(path.join(repo, file), content);
  await run(['add', file]);
  await run(['commit', '-q', '-m', msg]);
  return (await run(['rev-parse', 'HEAD'])).trim();
}

beforeEach(async () => {
  tmp = await mkdtemp(path.join(os.tmpdir(), 'strukt-branch-'));
  repo = path.join(tmp, 'repo');
  await git(['init', '-q', '-b', 'main', repo], { cwd: tmp });
  await commit('a.ts', Array.from({ length: 20 }, (_, i) => `line ${i}`).join('\n') + '\n', 'init');
  await run(['checkout', '-q', '-b', 'work']);
});
afterEach(() => rm(tmp, { recursive: true, force: true }));

describe('branch state', () => {
  it('counts own commits, behind and uncommitted files', async () => {
    await commit('b.ts', 'b\n', 'add b');
    await run(['checkout', '-q', 'main']);
    await commit('c.ts', 'c\n', 'base moves');
    await run(['checkout', '-q', 'work']);
    await writeFile(path.join(repo, 'b.ts'), 'changed\n');
    const s = await branchState(repo, 'main');
    expect(s.baseRef).toBe('main');
    expect(s.own).toHaveLength(1);
    expect(s.inBase).toEqual([]);
    expect(s.behind).toBe(1);
    expect(s.dirty).toEqual(['b.ts']);
    expect(await dirtyFiles(repo)).toEqual(['b.ts']);
  });

  it('does not count commits whose change the base already has', async () => {
    await commit('b.ts', 'b\n', 'add b');
    const mine = await commit('d.ts', 'd\n', 'add d');
    await run(['checkout', '-q', 'main']);
    // The base got "add b" by another route (a rewritten history).
    await commit('other.ts', 'o\n', 'other');
    await run(['cherry-pick', 'work~1']);
    await run(['checkout', '-q', 'work']);
    const s = await branchState(repo, 'main');
    expect(s.own).toEqual([mine]);
    expect(s.inBase).toHaveLength(1);
  });

  it('tells a force-pushed base from one that moved forward', async () => {
    const before = (await run(['rev-parse', 'main'])).trim();
    await run(['checkout', '-q', 'main']);
    await commit('e.ts', 'e\n', 'forward');
    expect(await wasForcePushed(repo, before, 'main')).toBe(false);
    const tip = (await run(['rev-parse', 'main'])).trim();
    await run(['reset', '-q', '--hard', before]);
    await commit('f.ts', 'f\n', 'rewritten');
    expect(await wasForcePushed(repo, tip, 'main')).toBe(true);
    expect(await wasForcePushed(repo, 'not-a-sha', 'main')).toBe(false);
  });

  it('hashes each file’s change the same after a rebase moves its lines', async () => {
    await run(['checkout', '-q', 'work']);
    const lines = Array.from({ length: 20 }, (_, i) => (i === 15 ? 'changed 15' : `line ${i}`));
    await commit('a.ts', lines.join('\n') + '\n', 'change line 15');
    const before = await fileChanges(repo, 'main', 'HEAD');
    await run(['checkout', '-q', 'main']);
    await commit(
      'a.ts',
      ['top', ...Array.from({ length: 20 }, (_, i) => `line ${i}`)].join('\n') + '\n',
      'top',
    );
    await run(['checkout', '-q', 'work']);
    await run(['rebase', '-q', 'main']);
    const mb = (await run(['merge-base', 'HEAD', 'main'])).trim();
    const after = await fileChanges(repo, mb, 'HEAD');
    expect(after).toEqual(before);
    expect(before[0]).toMatchObject({ path: 'a.ts', lines: 2 });
    expect(await linesBetween(repo, 'main', 'HEAD')).toEqual({ 'a.ts': 2 });
  });

  it('hashes many files from one diff exactly as diffing each file did', async () => {
    await run(['checkout', '-q', 'work']);
    await writeFile(path.join(repo, 'with space.ts'), 'a\nb\n');
    await writeFile(path.join(repo, 'bin.dat'), Buffer.from([0, 1, 2, 3, 0, 255]));
    await writeFile(path.join(repo, 'z.md'), '# z\n');
    await run(['add', '-A']);
    await run(['commit', '-q', '-m', 'many', '--', '.']);
    const mb = (await run(['merge-base', 'HEAD', 'main'])).trim();
    const got = await fileChanges(repo, mb, 'HEAD');
    const each = await Promise.all(
      got.map(async (f) => {
        const patch = await git(['diff', '--no-renames', '--unified=1', mb, 'HEAD', '--', f.path], {
          cwd: repo,
        });
        const body = patch
          .split('\n')
          .filter((l) => !/^(diff --git|index |@@)/.test(l))
          .join('\n');
        return createHash('sha256').update(body).digest('hex').slice(0, 32);
      }),
    );
    expect(got.map((f) => f.hash)).toEqual(each);
    expect(got.map((f) => f.path)).toEqual(expect.arrayContaining(['with space.ts', 'bin.dat', 'z.md']));
    const shas = (await run(['rev-list', '--reverse', `${mb}..HEAD`])).trim().split('\n');
    expect(await commitMessages(repo, shas)).toEqual(
      await Promise.all(shas.map(async (s) => (await run(['log', '-1', '--format=%B', s])).trim())),
    );
  });
});
