import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { configuredHooksPath, copyHooksFolder, hooksProblem, mainCheckoutOf } from '../src';

let tmp: string;
let main: string;
let space: string;
const env = {
  ...process.env,
  GIT_AUTHOR_NAME: 't',
  GIT_AUTHOR_EMAIL: 't@t',
  GIT_COMMITTER_NAME: 't',
  GIT_COMMITTER_EMAIL: 't@t',
};
const run = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, { cwd, env, stdio: 'pipe' }).toString();

/** A repo set up like husky 9: hooks in .husky/, git pointed at the gitignored .husky/_. */
function huskyRepo() {
  run(tmp, 'init', '-q', '-b', 'main', main);
  writeFileSync(path.join(main, '.gitignore'), 'node_modules\n.husky/_\n');
  mkdirSync(path.join(main, '.husky', '_'), { recursive: true });
  writeFileSync(
    path.join(main, '.husky', 'pre-commit'),
    'echo hook-ran > "$(git rev-parse --show-toplevel)/ran"\n',
  );
  // husky 9's stubs: each hook sources `h`, which runs .husky/<hook>.
  writeFileSync(
    path.join(main, '.husky', '_', 'h'),
    '#!/usr/bin/env sh\nn=$(basename "$0")\ns=$(dirname "$(dirname "$0")")/$n\n[ ! -f "$s" ] && exit 0\nsh -e "$s" "$@"\n',
    { mode: 0o755 },
  );
  writeFileSync(path.join(main, '.husky', '_', 'pre-commit'), '#!/usr/bin/env sh\n. "$(dirname "$0")/h"\n', {
    mode: 0o755,
  });
  run(main, 'config', 'core.hooksPath', '.husky/_');
  run(main, 'add', '-A');
  run(main, 'commit', '-q', '-m', 'init');
  run(main, 'worktree', 'add', '-q', '-b', 'space', space);
}

beforeEach(() => {
  tmp = realpathSync(mkdtempSync(path.join(tmpdir(), 'strukt-hooks-')));
  main = path.join(tmp, 'main');
  space = path.join(tmp, 'space');
});
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

describe('git hooks in a worktree', () => {
  it('finds the hooks path a new worktree is missing, copies it and the hook runs again', async () => {
    huskyRepo();
    expect(await configuredHooksPath(space)).toBe('.husky/_');
    expect(await mainCheckoutOf(space)).toBe(main);

    // The skip this fixes: git commits in the worktree and runs nothing.
    writeFileSync(path.join(space, 'a'), 'a');
    run(space, 'add', 'a');
    run(space, 'commit', '-q', '-m', 'a');
    expect(existsSync(path.join(space, 'ran'))).toBe(false);

    const problem = await hooksProblem(space);
    expect(problem).toEqual({ path: '.husky/_', from: path.join(main, '.husky/_') });
    expect(await copyHooksFolder(space, problem!)).toBe(true);
    expect(await hooksProblem(space)).toBeNull();

    writeFileSync(path.join(space, 'b'), 'b');
    run(space, 'add', 'b');
    run(space, 'commit', '-q', '-m', 'b');
    expect(readFileSync(path.join(space, 'ran'), 'utf8').trim()).toBe('hook-ran');
  });

  it('says when the main checkout has no copy either', async () => {
    huskyRepo();
    rmSync(path.join(main, '.husky', '_'), { recursive: true });
    expect(await hooksProblem(space)).toEqual({ path: '.husky/_', from: null });
    expect(await copyHooksFolder(space, { path: '.husky/_', from: null })).toBe(false);
  });

  it('is fine with no hooks path: worktrees share .git/hooks', async () => {
    run(tmp, 'init', '-q', '-b', 'main', main);
    writeFileSync(path.join(main, 'f'), 'f');
    run(main, 'add', '-A');
    run(main, 'commit', '-q', '-m', 'init');
    run(main, 'worktree', 'add', '-q', '-b', 'space', space);
    expect(await configuredHooksPath(space)).toBeNull();
    expect(await hooksProblem(space)).toBeNull();
  });

  it('reads a hooks path set only for the worktree', async () => {
    huskyRepo();
    run(main, 'config', '--unset', 'core.hooksPath');
    run(main, 'config', 'extensions.worktreeConfig', 'true');
    run(space, 'config', '--worktree', 'core.hooksPath', '.githooks');
    expect(await configuredHooksPath(space)).toBe('.githooks');
    expect(await hooksProblem(space)).toEqual({ path: '.githooks', from: null });
  });

  it("finds husky 4 to 8's missing helper folder beside tracked hooks", async () => {
    run(tmp, 'init', '-q', '-b', 'main', main);
    writeFileSync(path.join(main, '.gitignore'), '_\n');
    mkdirSync(path.join(main, '.husky', '_'), { recursive: true });
    writeFileSync(path.join(main, '.husky', '_', 'husky.sh'), '# helper\n');
    writeFileSync(path.join(main, '.husky', 'pre-commit'), '. "$(dirname "$0")/_/husky.sh"\n');
    run(main, 'config', 'core.hooksPath', '.husky');
    run(main, 'add', '-A');
    run(main, 'commit', '-q', '-m', 'init');
    run(main, 'worktree', 'add', '-q', '-b', 'space', space);
    const problem = await hooksProblem(space);
    expect(problem).toEqual({ path: '.husky/_', from: path.join(main, '.husky', '_') });
    await copyHooksFolder(space, problem!);
    expect(existsSync(path.join(space, '.husky', '_', 'husky.sh'))).toBe(true);
  });

  it('never copies through a link in the space', async () => {
    huskyRepo();
    rmSync(path.join(space, '.husky'), { recursive: true });
    mkdirSync(path.join(tmp, 'elsewhere'));
    symlinkSync(path.join(tmp, 'elsewhere'), path.join(space, '.husky'));
    const problem = await hooksProblem(space);
    await expect(copyHooksFolder(space, problem!)).rejects.toThrow(/link/);
    expect(existsSync(path.join(tmp, 'elsewhere', '_'))).toBe(false);
  });
});
