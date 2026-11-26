import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { CoreOptions } from '@strukt/core';
import { clonefile } from '@strukt/native-darwin';
import type { Logger } from '@strukt/shared';
import { trackGroup } from './groups';

/** Longest a setup command (an install, usually) may run before the space is marked blocked. */
export const SETUP_TIMEOUT_MS = 20 * 60_000;

/** Puts a command under the agent's sandbox (the checks' wrap), or undefined when it's off. */
export type SetupWrap = (
  cwd: string,
  argv: readonly string[],
) => { command: string; args: string[]; env?: Record<string, string> };

/**
 * Runs a project's setup command in a space, in a shell inside the space's folder. The command is
 * one you confirmed in the project settings, but the package.json scripts it runs come from the
 * branch: on a branch an agent may have committed to, it runs like the checks, in the agent's
 * sandbox and without credentials (`wrap`, `dropEnv`). Fails with its last output lines.
 */
export function runSetupCommand(
  command: string,
  cwd: string,
  {
    timeoutMs = SETUP_TIMEOUT_MS,
    wrap,
    dropEnv = [],
  }: { timeoutMs?: number; wrap?: SetupWrap; dropEnv?: readonly string[] } = {},
): Promise<void> {
  const env: Record<string, string | undefined> = { ...process.env, CI: '1' };
  for (const name of dropEnv) delete env[name];
  const argv = wrap ? wrap(cwd, ['/bin/sh', '-c', command]) : { command: '/bin/sh', args: ['-c', command] };
  return new Promise((resolve, reject) => {
    const child = spawn(argv.command, argv.args, {
      cwd,
      env: { ...env, ...('env' in argv ? argv.env : {}) },
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: true,
    });
    trackGroup(child);
    let tail = '';
    const keep = (chunk: Buffer) => {
      tail = (tail + chunk.toString('utf8')).slice(-4000);
    };
    child.stdout.on('data', keep);
    child.stderr.on('data', keep);
    const timer = setTimeout(() => {
      try {
        if (child.pid) process.kill(-child.pid, 'SIGKILL');
      } catch {
        child.kill('SIGKILL');
      }
    }, timeoutMs);
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      if (code === 0) return resolve();
      const last = tail.trim().split('\n').slice(-5).join('\n');
      const why = signal ? `stopped after ${Math.round(timeoutMs / 60_000)} minutes` : `exited with ${code}`;
      reject(new Error(`The setup command (${command}) ${why}.${last ? `\n${last}` : ''}`));
    });
  });
}

/** Space setup as the daemon runs it: spaces under <home>/spaces, APFS clones, setup commands. */
export function spaceSetup(
  home: string,
  log: Logger,
  agentBranch: { wrap?: SetupWrap; dropEnv: readonly string[] } = { dropEnv: [] },
): NonNullable<CoreOptions['spaces']> {
  const root = join(home, 'spaces');
  mkdirSync(root, { recursive: true, mode: 0o700 });
  return {
    root,
    clone: clonefile,
    runCommand: (command, cwd, options) =>
      runSetupCommand(command, cwd, options?.fromAgent ? { ...agentBranch } : {}),
    onError: (err, context) => log.warn({ err, context }, 'space setup problem'),
  };
}
