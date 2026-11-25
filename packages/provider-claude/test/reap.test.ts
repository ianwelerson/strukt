import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { agentSpawn } from '../src/provider';
import { killGroup, REAP_GRACE_S, reaperArgv, REAPER_SCRIPT } from '../src/reap';
import { FAKE_AGENT } from './fixtures/fake-agent';

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

async function until(check: () => boolean, ms: number): Promise<boolean> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (check()) return true;
    await new Promise((r) => setTimeout(r, 50));
  }
  return check();
}

/** Reads the first line a stream prints: the fake agent's `<agent pid> <server pid>`. */
const pidsFrom = (stream: NodeJS.ReadableStream) =>
  new Promise<[number, number]>((resolve) => {
    let text = '';
    stream.on('data', (d: Buffer) => {
      text += d.toString();
      const line = text.split('\n')[0];
      if (text.includes('\n')) resolve(line!.split(' ').map(Number) as [number, number]);
    });
  });

describe.skipIf(process.platform === 'win32')('reaping an agent’s process group', () => {
  it('starts the agent through a shell that hands the lifeline to the watcher only', () => {
    const [command, argv] = reaperArgv('/usr/bin/sandbox-exec', ['-p', 'x', 'claude']);
    expect(command).toBe('/bin/sh');
    expect(argv).toEqual(['-c', REAPER_SCRIPT, 'strukt-agent', '/usr/bin/sandbox-exec', '-p', 'x', 'claude']);
    expect(REAPER_SCRIPT).toContain('exec "$@" 4<&-');
    expect(REAPER_SCRIPT).toContain('STRUKT_PROCESS=strukt');
    expect(killGroup(undefined)).toBe(false);
  });

  it('stops the agent and its MCP server when the daemon is killed', async () => {
    const tsx = createRequire(import.meta.url).resolve('tsx');
    const daemon = spawn(
      process.execPath,
      ['--import', pathToFileURL(tsx).href, path.join(import.meta.dirname, 'fixtures', 'reap-daemon.ts')],
      { stdio: ['ignore', 'pipe', 'inherit'] },
    );
    const [agent, server] = await pidsFrom(daemon.stdout!);
    expect(alive(agent) && alive(server)).toBe(true);
    // The agent leads a group of its own: the daemon's group isn't it.
    daemon.kill('SIGKILL');
    // SIGTERM stops the agent at once; the server ignores it, so SIGKILL follows the grace.
    expect(await until(() => !alive(agent), 3000)).toBe(true);
    expect(await until(() => !alive(server), REAP_GRACE_S * 1000 + 3000)).toBe(true);
  }, 20_000);

  it('stops the rest of the group when the agent exits by itself', async () => {
    const child = agentSpawn({})({
      command: process.execPath,
      args: ['-e', FAKE_AGENT],
      cwd: process.cwd(),
      env: { PATH: process.env.PATH ?? '/usr/bin:/bin' },
      signal: new AbortController().signal,
    } as never);
    const [agent, server] = await pidsFrom(child.stdout);
    expect(agent).toBe((child as unknown as { pid: number }).pid);
    child.stdin.write('bye\n');
    expect(await until(() => !alive(agent), 3000)).toBe(true);
    expect(await until(() => !alive(server), REAP_GRACE_S * 1000 + 3000)).toBe(true);
  }, 20_000);
});
