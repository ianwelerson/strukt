/**
 * A temporary repo with a bare remote, a space worktree and a core with the fake agent, for the
 * workflow, checks, review and PR tests. Nothing reaches the network.
 */
import { openDatabase, type Database } from '@strukt/db';
import { git } from '@strukt/git';
import { ProviderRegistry, type CodeHostProvider } from '@strukt/providers';
import { createFakeProvider, type FakeProvider, type FakeScript } from '@strukt/providers/testing';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createCore, type ChecksRunner, type Core, type CoreOptions } from '../src';

/**
 * A small checks runner for core tests (the real one is @strukt/verify's, a layer core can't
 * import). It runs each command with sh in the worktree and stops at the first failure.
 */
export const shellRunner: ChecksRunner = async (req) => {
  const commands = req.commands.map((command) => ({
    command,
    status: 'queued' as const,
    exitCode: null as number | null,
    durationMs: 0,
    tail: '',
  }));
  let status: 'passed' | 'failed' = 'passed';
  const out = [];
  for (const c of commands) {
    if (status === 'failed') {
      out.push({ ...c, status: 'skipped' as const });
      continue;
    }
    const r = spawnSync('/bin/sh', ['-c', c.command], { cwd: req.cwd, encoding: 'utf8' });
    const passed = r.status === 0;
    if (!passed) status = 'failed';
    out.push({
      ...c,
      status: passed ? ('passed' as const) : ('failed' as const),
      exitCode: r.status,
      tail: `${r.stdout}${r.stderr}`.trim(),
    });
  }
  return { status, commands: out, rewrote: [] };
};

export const GIT_ENV = {
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'T',
  GIT_AUTHOR_EMAIL: 't@example.invalid',
  GIT_COMMITTER_NAME: 'T',
  GIT_COMMITTER_EMAIL: 't@example.invalid',
};

export interface Fixture {
  base: string;
  remote: string;
  repo: string;
  worktree: string;
  database: Database;
  core: Core;
  fake: FakeProvider;
  registry: ProviderRegistry;
  projectId: string;
  spaceId: string;
  run(cwd: string, ...args: string[]): Promise<string>;
  head(cwd?: string): Promise<string>;
  /** Writes a file in the worktree and commits it. */
  commit(file: string, content: string, message?: string): Promise<string>;
  close(): Promise<void>;
}

export async function waitFor<T>(fn: () => T | undefined | false | null, ms = 4000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = fn();
    if (value) return value;
    if (Date.now() > deadline) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 5));
  }
}

export async function waitForAsync<T>(
  fn: () => Promise<T | undefined | false | null>,
  ms = 6000,
): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await fn();
    if (value) return value;
    if (Date.now() > deadline) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 10));
  }
}

export interface FixtureOptions {
  script?: FakeScript;
  core?: (registry: ProviderRegistry) => CoreOptions;
  /** Registers more providers before the core starts. */
  providers?: (registry: ProviderRegistry) => void;
  remoteUrl?: (remote: string) => string;
  /**
   * The project's remote is `git@fakehost.invalid:acme/web.git`, which this fake code host
   * owns; a global insteadOf (the user's own config, which pushes may use) maps it to the bare
   * repo, so pushes and fetches stay on disk.
   */
  codeHost?: CodeHostProvider;
}

export const FAKE_REMOTE = 'git@fakehost.invalid:acme/web.git';

export async function makeFixture(options: FixtureOptions = {}): Promise<Fixture> {
  const base = realpathSync(mkdtempSync(path.join(tmpdir(), 'strukt-wf-')));
  const homeBefore = process.env.HOME;
  process.env.HOME = base;
  process.env.GIT_CONFIG_NOSYSTEM = '1';
  const env = { ...GIT_ENV, HOME: base };
  const run = (cwd: string, ...args: string[]) => git(args, { cwd, env });
  const remote = path.join(base, 'remote.git');
  const repo = path.join(base, 'repo');
  const worktree = path.join(base, 'spaces', 'feat-x');
  mkdirSync(repo);
  await run(base, 'init', '-q', '--bare', '-b', 'main', remote);
  await run(repo, 'init', '-q', '-b', 'main');
  writeFileSync(path.join(repo, 'README.md'), '# Repo\n');
  await run(repo, 'add', '.');
  await run(repo, 'commit', '-qm', 'init');
  await run(repo, 'remote', 'add', 'origin', remote);
  await run(repo, 'push', '-q', 'origin', 'main');
  await run(repo, 'fetch', '-q', 'origin');
  await run(repo, 'worktree', 'add', '-q', '-b', 'feat-x', worktree);

  const database = openDatabase({ file: ':memory:' });
  const fake = createFakeProvider(options.script ? { script: options.script } : {});
  const registry = new ProviderRegistry().register(
    { kind: 'agent', id: 'fake', displayName: 'Fake agent', auth: 'none', tested: true },
    fake,
  );
  if (options.codeHost)
    registry.register(
      { kind: 'code_host', id: options.codeHost.id, displayName: 'Fake host', auth: 'none', tested: true },
      options.codeHost,
    );
  options.providers?.(registry);
  const extra = options.core?.(registry) ?? {};
  const core = createCore(database, {
    providers: registry,
    checksRunner: shellRunner,
    ...extra,
    prRetryDelayMs: 0,
    ai: { registry, runtime: { idleCloseMs: 0 }, ...extra.ai },
  });
  core.settings.set({ key: 'ai.provider', value: 'fake' });
  // HOME is this folder, so this is the only git config the run sees. It names a user: git on macOS
  // makes one up from the Mac's name, but on Linux (CI) a commit without one fails.
  writeFileSync(
    path.join(base, '.gitconfig'),
    `[user]\n\tname = Strukt Test\n\temail = test@strukt.invalid\n` +
      (options.codeHost ? `[url "${remote}"]\n\tinsteadOf = ${FAKE_REMOTE}\n` : ''),
  );
  const remoteUrl = options.codeHost ? FAKE_REMOTE : (options.remoteUrl?.(remote) ?? remote);
  const project = core.projects.create({ repoPath: repo, name: 'web', remoteUrl });
  core.projects.update({ projectId: project.id, commands: { checks: 'test -f README.md' } });
  if (remoteUrl !== remote) await run(repo, 'remote', 'set-url', 'origin', remoteUrl);
  const space = core.spaces.create({
    projectId: project.id,
    title: 'Yearly price',
    branch: 'feat-x',
    base: 'main',
    worktreePath: worktree,
  });
  core.spaces.setStatus(space.id, 'ready');
  const head = async (cwd = worktree) => (await run(cwd, 'rev-parse', 'HEAD')).trim();
  return {
    base,
    remote,
    repo,
    worktree,
    database,
    core,
    fake,
    registry,
    projectId: project.id,
    spaceId: space.id,
    run,
    head,
    async commit(file, content, message = `change ${file}`) {
      writeFileSync(path.join(worktree, file), content);
      await run(worktree, 'add', file);
      await run(worktree, 'commit', '-qm', message);
      return head();
    },
    async close() {
      await core.shutdown();
      database.close();
      process.env.HOME = homeBefore;
      delete process.env.GIT_CONFIG_NOSYSTEM;
      // A check still exiting can write one more file: retry rather than fail on ENOTEMPTY.
      rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    },
  };
}
