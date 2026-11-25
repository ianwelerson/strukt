import { git } from '@strukt/git';
import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { checkCommands, createLocalCi } from '../src';

let repo: string;
let sha: string;
const env = {
  GIT_AUTHOR_NAME: 't',
  GIT_AUTHOR_EMAIL: 't@t',
  GIT_COMMITTER_NAME: 't',
  GIT_COMMITTER_EMAIL: 't@t',
};

beforeEach(async () => {
  repo = realpathSync(mkdtempSync(path.join(tmpdir(), 'strukt-ci-')));
  await git(['init', '-q', '-b', 'main'], { cwd: repo });
  writeFileSync(path.join(repo, 'a.txt'), 'a\n');
  await git(['add', '.'], { cwd: repo });
  await git(['commit', '-qm', 'init'], { cwd: repo, env });
  sha = (await git(['rev-parse', 'HEAD'], { cwd: repo })).trim();
});
afterEach(() => rmSync(repo, { recursive: true, force: true }));

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

describe('local CI', () => {
  it('runs each command on the exact commit and stops at the first failure', async () => {
    const run = createLocalCi();
    const ok = await run({ cwd: repo, sha, commands: ['echo lint ok', 'echo tests ok'] });
    expect(ok.status).toBe('passed');
    expect(ok.commands.map((c) => [c.status, c.tail])).toEqual([
      ['passed', 'lint ok'],
      ['passed', 'tests ok'],
    ]);
    const bad = await run({ cwd: repo, sha, commands: ['echo boom >&2; exit 3', 'echo never'] });
    expect(bad.status).toBe('failed');
    expect(bad.commands.map((c) => [c.status, c.exitCode])).toEqual([
      ['failed', 3],
      ['skipped', null],
    ]);
    expect(bad.commands[0]!.tail).toBe('boom');
  });

  it("carries the space's marker so the governor counts the checks", async () => {
    const run = createLocalCi();
    const r = await run({
      cwd: repo,
      sha,
      commands: ['echo "$STRUKT_SPACE_ID $STRUKT_PROCESS"'],
      spaceId: 'sp_1',
    });
    expect(r.commands[0]!.tail).toBe('sp_1 checks');
  });

  it('refuses another commit or uncommitted changes', async () => {
    const run = createLocalCi();
    expect((await run({ cwd: repo, sha: 'f'.repeat(40), commands: ['true'] })).error).toMatch(/not fffffff/);
    writeFileSync(path.join(repo, 'a.txt'), 'changed\n');
    expect((await run({ cwd: repo, sha, commands: ['true'] })).error).toMatch(/a.txt has uncommitted/);
  });

  it('reports checks that rewrite tracked files, and a branch that moved', async () => {
    const run = createLocalCi();
    const r = await run({ cwd: repo, sha, commands: ['echo formatted > a.txt'] });
    expect(r).toMatchObject({ status: 'passed', rewrote: ['a.txt'] });
    await git(['checkout', '-q', '--', 'a.txt'], { cwd: repo });
    const moved = await run({
      cwd: repo,
      sha,
      commands: [`git -c user.name=t -c user.email=t@t commit -q --allow-empty -m moved`],
    });
    expect(moved.status).toBe('error');
    expect(moved.error).toMatch(/moved/);
  });

  it('stops a command and everything it started', async () => {
    const run = createLocalCi({ killGraceMs: 200 });
    const stop = new AbortController();
    const pidFile = path.join(repo, 'child.pid');
    const pending = run({
      cwd: repo,
      sha,
      commands: [`sleep 30 & echo $! > ${pidFile}; wait`],
      signal: stop.signal,
    });
    for (let i = 0; i < 200 && !existsSync(pidFile); i++) await new Promise((r) => setTimeout(r, 10));
    const { readFileSync } = await import('node:fs');
    const child = Number(readFileSync(pidFile, 'utf8').trim());
    expect(alive(child)).toBe(true);
    stop.abort();
    const r = await pending;
    expect(r.status).toBe('stopped');
    expect(r.commands[0]).toMatchObject({ status: 'stopped', reason: 'stopped by you' });
    await new Promise((res) => setTimeout(res, 100));
    expect(alive(child)).toBe(false);
  });

  it('stops a command that is silent too long or runs too long', async () => {
    const silent = await createLocalCi({ silenceMs: 150, killGraceMs: 100 })({
      cwd: repo,
      sha,
      commands: ['sleep 5'],
    });
    expect(silent.commands[0]).toMatchObject({ status: 'timed_out' });
    expect(silent.commands[0]!.reason).toMatch(/no output/);
    const long = await createLocalCi({ timeoutMs: 200, killGraceMs: 100 })({
      cwd: repo,
      sha,
      commands: ['while true; do echo tick; sleep 0.05; done'],
    });
    expect(long.status).toBe('timed_out');
    expect(long.commands[0]!.reason).toMatch(/still running/);
  });

  it("takes one run's limits over the runner's defaults (the project's settings)", async () => {
    const run = createLocalCi({ killGraceMs: 100 });
    const silent = await run({ cwd: repo, sha, commands: ['sleep 5'], silenceMs: 150 });
    expect(silent.commands[0]).toMatchObject({
      status: 'timed_out',
      reason: expect.stringMatching(/no output/),
    });
    const long = await run({
      cwd: repo,
      sha,
      commands: ['while true; do echo tick; sleep 0.05; done'],
      timeoutMs: 200,
    });
    expect(long.commands[0]).toMatchObject({
      status: 'timed_out',
      reason: expect.stringMatching(/still running/),
    });
  });

  it('drops host credentials from the environment the checks inherit (D19.4)', async () => {
    process.env.GH_TOKEN = 'gho_from_the_daemon';
    try {
      const r = await createLocalCi({ dropEnv: ['GH_TOKEN'] })({
        cwd: repo,
        sha,
        commands: ['echo "token=${GH_TOKEN:-none} ci=$CI"'],
      });
      expect(r.commands[0]!.tail).toBe('token=none ci=1');
    } finally {
      delete process.env.GH_TOKEN;
    }
  });

  it("gives commands the wrapper's environment, and says what the sandbox blocked", async () => {
    const run = createLocalCi({
      wrap: (_req, argv) => ({ command: argv[0]!, args: argv.slice(1), env: { npm_config_cache: '/c/npm' } }),
    });
    const r = await run({
      cwd: repo,
      sha,
      commands: [
        'echo "cache=$npm_config_cache" && echo "mkdir: /opt/x/y: Operation not permitted" >&2 && exit 1',
      ],
    });
    expect(r.status).toBe('failed');
    expect(r.commands[0]!.tail).toContain('cache=/c/npm');
    expect(r.commands[0]!.tail).toMatch(/\nStrukt: The sandbox blocked access to \/opt\/x\/y\. /);
  });

  it('runs each command through the wrapper the daemon gives it (the OS sandbox)', async () => {
    const seen: { cwd: string; argv: readonly string[] }[] = [];
    const run = createLocalCi({
      wrap: (req, argv) => {
        seen.push({ cwd: req.cwd, argv });
        return { command: '/usr/bin/env', args: ['WRAPPED=yes', ...argv] };
      },
    });
    const r = await run({ cwd: repo, sha, commands: ['echo "wrapped=$WRAPPED"'] });
    expect(r.commands[0]!.tail).toBe('wrapped=yes');
    expect(seen).toEqual([{ cwd: repo, argv: ['/bin/sh', '-c', 'echo "wrapped=$WRAPPED"'] }]);
    const refused = await createLocalCi({
      wrap: () => {
        throw new Error('no sandbox profile for this space');
      },
    })({ cwd: repo, sha, commands: ['touch ran'] });
    expect(refused.status).toBe('error');
    expect(refused.error).toContain('no sandbox profile');
    expect(existsSync(path.join(repo, 'ran'))).toBe(false);
  });

  it('reads one command per line from the project setting', () => {
    expect(checkCommands('pnpm lint\n\n# note\n pnpm test ')).toEqual(['pnpm lint', 'pnpm test']);
    expect(checkCommands(undefined)).toEqual([]);
  });
});
