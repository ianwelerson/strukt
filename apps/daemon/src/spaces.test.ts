import { createDaemonClient } from '@strukt/api';
import { createLogger } from '@strukt/shared';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { runDaemon, type RunningDaemon } from './daemon';
import { runSetupCommand } from './spaces';

const log = createLogger({ level: 'silent' });
const dirs: string[] = [];
let daemon: RunningDaemon | undefined;

afterEach(async () => {
  await daemon?.stop('asked');
  daemon = undefined;
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const temp = () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'strukt-sp-')));
  dirs.push(dir);
  return dir;
};

describe('setup commands', () => {
  it('runs in the space folder and reports the last lines when it fails', async () => {
    const dir = temp();
    await runSetupCommand('echo ok > done.txt', dir);
    expect(readFileSync(join(dir, 'done.txt'), 'utf8')).toBe('ok\n');
    await expect(runSetupCommand('echo "missing lockfile" >&2; exit 3', dir)).rejects.toThrow(
      /exited with 3\.\nmissing lockfile/,
    );
    await expect(runSetupCommand('sleep 5', dir, { timeoutMs: 100 })).rejects.toThrow(/stopped after/);
  });

  it("on an agent's branch: runs through the sandbox wrap, without credentials", async () => {
    const dir = temp();
    process.env.GITHUB_TOKEN_TEST_ONLY = 'dummy';
    const wrapped: string[][] = [];
    try {
      await runSetupCommand('echo "token=${GITHUB_TOKEN_TEST_ONLY:-none}" > env.txt', dir, {
        wrap: (cwd, argv) => {
          wrapped.push([cwd, ...argv]);
          return { command: argv[0]!, args: argv.slice(1) };
        },
        dropEnv: ['GITHUB_TOKEN_TEST_ONLY'],
      });
    } finally {
      delete process.env.GITHUB_TOKEN_TEST_ONLY;
    }
    expect(wrapped[0]?.slice(0, 3)).toEqual([dir, '/bin/sh', '-c']);
    expect(readFileSync(join(dir, 'env.txt'), 'utf8')).toBe('token=none\n');
  });
});

describe.runIf(process.platform === 'darwin')('spaces in the daemon', () => {
  it('creates a space through the API: it opens at once and is set up in the background', async () => {
    const home = temp();
    const started = await runDaemon({ home, log, housekeepingJobs: [] });
    if (started.status !== 'running') throw new Error('expected a fresh daemon');
    daemon = started;
    const repo = temp();
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: repo });
    writeFileSync(join(repo, 'package.json'), JSON.stringify({ name: 'r', scripts: { dev: 'x' } }));
    execFileSync('git', ['add', '.'], { cwd: repo });
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'init'], {
      cwd: repo,
    });

    const app = createDaemonClient({ socketPath: daemon.info.socket, token: daemon.info.token });
    // Without a lockfile `npm ci` would fail; this project needs no install.
    const [project] = await app.api.projects.add.mutate({
      repoPath: repo,
      projects: [{ appPath: '.', name: 'r', commands: { setup: '', run: 'npm run dev' } }],
    });
    const space = await app.api.spaces.create.mutate({
      projectId: project!.id,
      title: 'Hello',
      start: 'blank',
    });
    expect(space.status).toBe('setting_up');
    const ready = await daemon.core.spaces.settled(space.id);
    expect(ready.status).toBe('ready');
    expect(ready.worktreePath!.startsWith(join(home, 'spaces'))).toBe(true);
    expect(existsSync(join(ready.worktreePath!, 'package.json'))).toBe(true);

    // Spin off: a new space stacked on this one, with the handover as its brief.
    const spun = await app.api.spaces.spinOff.mutate({
      spaceId: space.id,
      title: 'Hello, next step',
      handover: '- Carry on from Hello',
    });
    const after = await daemon.core.spaces.settled(spun.id);
    expect(after.stackedOn).toBe(space.id);
    expect(readFileSync(join(after.worktreePath!, '.strukt', 'local', 'brief.md'), 'utf8')).toContain(
      'Carry on from Hello',
    );
    await app.close();
  });
});
