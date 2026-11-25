/**
 * A stand-in daemon for the reaping test: starts a fake agent through `agentSpawn`, prints the
 * pids the agent reports, then waits to be killed.
 */
import { agentSpawn } from '../../src/provider';
import { FAKE_AGENT } from './fake-agent';

const child = agentSpawn({})({
  command: process.execPath,
  args: ['-e', FAKE_AGENT],
  cwd: process.cwd(),
  env: { PATH: process.env.PATH ?? '/usr/bin:/bin' },
  signal: new AbortController().signal,
} as never);
child.stdout.on('data', (d: Buffer) => process.stdout.write(d));
setInterval(() => {}, 60_000);
