// A workspace stacked on a branch that merged moves onto that branch's base, without its commits;
// a conflict aborts the rebase and leaves the branch as it was. Real git, a local "origin".
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assert, test } from 'orca/testing';
import type * as RetargetModule from '../src/worker/retarget';

const { moveOnto } = (await import('../dist/test/retarget.mjs' as string)) as typeof RetargetModule;
const g = (cwd: string, ...a: string[]) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@e.invalid', ...a], {
    cwd,
    encoding: 'utf8',
  }).trim();

function repos() {
  const base = mkdtempSync(join(tmpdir(), 'so-retarget-'));
  const origin = join(base, 'origin.git');
  const work = join(base, 'work');
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', origin]);
  execFileSync('git', ['clone', '-q', origin, work]);
  writeFileSync(join(work, 'a.txt'), 'a\n');
  g(work, 'add', '-A');
  g(work, 'commit', '-qm', 'init');
  g(work, 'push', '-q', 'origin', 'main');
  // parent: one commit on main; child: one commit on parent.
  g(work, 'checkout', '-qb', 'parent');
  writeFileSync(join(work, 'p.txt'), 'parent\n');
  g(work, 'add', '-A');
  g(work, 'commit', '-qm', 'parent work');
  g(work, 'checkout', '-qb', 'child');
  writeFileSync(join(work, 'c.txt'), 'child\n');
  g(work, 'add', '-A');
  g(work, 'commit', '-qm', 'child work');
  g(work, 'push', '-q', 'origin', 'child');
  return { work, origin };
}

test('a stacked branch moves onto main once the branch it built on merged', async () => {
  const { work } = repos();
  // The parent is squash-merged into main, as a code host does.
  g(work, 'checkout', '-q', 'main');
  g(work, 'merge', '-q', '--squash', 'parent');
  g(work, 'commit', '-qm', 'parent work (squashed)');
  g(work, 'push', '-q', 'origin', 'main');
  g(work, 'checkout', '-q', 'child');
  const r = await moveOnto({ path: work, branch: 'child', from: 'parent', to: 'main' });
  assert.equal(r.pushed, true);
  assert.equal(
    g(work, 'rev-list', '--count', 'origin/main..child'),
    '1',
    'only the child’s own commit is left',
  );
  assert.equal(
    g(work, 'log', '-1', '--format=%s', 'origin/child'),
    'child work',
    'the moved branch is pushed',
  );
});

test('a conflict aborts and leaves the branch as it was', async () => {
  const { work } = repos();
  g(work, 'checkout', '-q', 'main');
  writeFileSync(join(work, 'c.txt'), 'main changed it\n');
  g(work, 'add', '-A');
  g(work, 'commit', '-qm', 'conflicting');
  g(work, 'push', '-q', 'origin', 'main');
  g(work, 'checkout', '-q', 'child');
  const before = g(work, 'rev-parse', 'HEAD');
  await assert.rejects(moveOnto({ path: work, branch: 'child', from: 'parent', to: 'main' }), /conflicts/);
  assert.equal(g(work, 'rev-parse', 'HEAD'), before);
  assert.equal(g(work, 'status', '--porcelain'), '');
});
