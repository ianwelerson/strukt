import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { guardTool, initBash, type PolicyContext } from '../src';
import { gitDirsOf, sandboxAvailable, sandboxedCommand, sandboxProfile } from '../src/sandbox';

// Scenario 9 of the editor and AI brief: two spaces of one project are sibling git worktrees
// of the same repo. The agent of one space must never change the other's files, index or
// branch, whether it asks through a tool (the guard) or a command gets past it (the sandbox).

let base: string;
let home: string;
let strukt: string;
let tmp: string;
let repo: string;
let mine: string;
let sibling: string;
let env: Record<string, string>;

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, { cwd, env, stdio: 'pipe' }).toString();

beforeAll(() => {
  initBash();
  base = realpathSync(mkdtempSync(path.join(tmpdir(), 'strukt-siblings-')));
  home = path.join(base, 'home');
  strukt = path.join(base, 'strukt');
  tmp = path.join(base, 'tmp');
  repo = path.join(base, 'repo');
  // Spaces beside each other, outside Strukt's data folder (a folder you picked for spaces).
  mine = path.join(base, 'spaces', 'feat-a');
  sibling = path.join(base, 'spaces', 'feat-b');
  for (const d of [home, strukt, tmp, repo, path.dirname(mine)]) mkdirSync(d, { recursive: true });
  env = {
    PATH: '/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin:/usr/local/bin',
    HOME: home,
    TMPDIR: tmp,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'T',
    GIT_AUTHOR_EMAIL: 't@example.invalid',
    GIT_COMMITTER_NAME: 'T',
    GIT_COMMITTER_EMAIL: 't@example.invalid',
  };
  git(repo, 'init', '-q', '-b', 'main');
  writeFileSync(path.join(repo, 'price.ts'), 'export const price = 10;\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-qm', 'init');
  git(repo, 'worktree', 'add', '-q', '-b', 'feat-a', mine);
  git(repo, 'worktree', 'add', '-q', '-b', 'feat-b', sibling);
});

afterAll(() => rmSync(base, { recursive: true, force: true }));

describe("the guard keeps one space's agent out of a sibling space", () => {
  const ctx = (): PolicyContext => ({
    mode: 'space',
    spaceRoot: mine,
    branch: 'feat-a',
    protectedBranches: ['main'],
    struktHome: strukt,
    home,
    checksPassed: false,
  });

  it('allows edits in its own space', () => {
    expect(guardTool('Edit', { file_path: path.join(mine, 'price.ts') }, ctx()).verdict).toBe('allow');
    expect(guardTool('Write', { file_path: path.join(mine, 'new.ts') }, ctx()).verdict).toBe('allow');
  });

  it("never allows the file tools to write the sibling's files", () => {
    for (const tool of ['Edit', 'Write', 'MultiEdit']) {
      const d = guardTool(tool, { file_path: path.join(sibling, 'price.ts') }, ctx());
      expect(d.verdict, tool).not.toBe('allow');
      expect(d.reason, tool).toBeTruthy();
    }
    // The same through a relative path from the space.
    expect(guardTool('Write', { file_path: '../feat-b/price.ts' }, ctx()).verdict).not.toBe('allow');
  });

  it("never allows a command to write, move or delete the sibling's files", () => {
    for (const command of [
      `echo x > ${sibling}/price.ts`,
      'echo x > ../feat-b/price.ts',
      `cp price.ts ${sibling}/copy.ts`,
      `mv price.ts ../feat-b/price.ts`,
      'rm -rf ../feat-b',
      `sed -i '' 's/10/12/' ../feat-b/price.ts`,
      `git -C ${sibling} commit -am x`,
      `cd ../feat-b && git commit --allow-empty -m x`,
      'git branch -f feat-b HEAD',
    ]) {
      const d = guardTool('Bash', { command }, ctx());
      expect(d.verdict, command).not.toBe('allow');
    }
  });
});

/** Real commands under sandbox-exec, as the agent process runs them. macOS only. */
describe.skipIf(!sandboxAvailable())("the sandbox refuses writes into a sibling space's worktree", () => {
  let profile: string;
  const run = (script: string, cwd = mine) => {
    const c = sandboxedCommand(profile, '/bin/sh', ['-c', script]);
    const r = spawnSync(c.command, c.args, { cwd, env, encoding: 'utf8' });
    return { ok: r.status === 0, out: `${r.stdout}${r.stderr}` };
  };

  beforeAll(() => {
    const dirs = gitDirsOf(mine)!;
    profile = sandboxProfile({
      spaceRoot: mine,
      struktHome: strukt,
      home,
      // Only this temp folder: the spaces here live under the system's temp folder.
      tempDirs: [tmp],
      git: { ...dirs, branch: 'feat-a' },
    });
  });

  it('writes and commits in its own space', () => {
    expect(run('echo "export const price = 12;" > price.ts && git commit -qam "raise the price"').ok).toBe(
      true,
    );
    expect(git(mine, 'log', '-1', '--format=%s').trim()).toBe('raise the price');
  });

  it("can't write, create or delete files in the sibling space", () => {
    expect(run(`echo x > "${sibling}/price.ts"`).ok).toBe(false);
    expect(run('echo x > ../feat-b/new.ts').ok).toBe(false);
    expect(run('rm ../feat-b/price.ts').ok).toBe(false);
    expect(run('mkdir ../feat-b/src').ok).toBe(false);
    expect(run('ln -s ../feat-b theirs && echo x > theirs/price.ts').ok).toBe(false);
    expect(readFileSync(path.join(sibling, 'price.ts'), 'utf8')).toBe('export const price = 10;\n');
  });

  it("can't stage, commit or move the sibling's branch", () => {
    writeFileSync(path.join(sibling, 'local.ts'), 'mine\n');
    expect(run(`git -C "${sibling}" add local.ts`).ok).toBe(false);
    expect(run(`git -C "${sibling}" commit --allow-empty -qm x`).ok).toBe(false);
    expect(run('git branch -f feat-b HEAD').ok).toBe(false);
    expect(run('git update-ref refs/heads/feat-b HEAD').ok).toBe(false);
    expect(git(sibling, 'log', '-1', '--format=%s').trim()).toBe('init');
    expect(git(sibling, 'status', '--porcelain').trim()).toBe('?? local.ts');
    rmSync(path.join(sibling, 'local.ts'));
  });

  it('can still read the sibling (spaces outside the data folder are readable, not writable)', () => {
    // Reads are limited only for spaces inside Strukt's data folder (sandbox.test.ts).
    expect(run('cat ../feat-b/price.ts').out).toContain('price = 10');
  });
});
