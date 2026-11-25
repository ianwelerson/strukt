import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { CoreOptions } from '@strukt/core';
import { clonefile } from '@strukt/native-darwin';
import type { Logger } from '@strukt/shared';

/** Longest a setup command (an install, usually) may run before the space is marked blocked. */
export const SETUP_TIMEOUT_MS = 20 * 60_000;

/**
 * Runs a project's setup command in a space. The command is one you confirmed in the project
 * settings, so it runs in a shell, inside the space's folder. Fails with its last output lines.
 */
export function runSetupCommand(
  command: string,
  cwd: string,
  { timeoutMs = SETUP_TIMEOUT_MS }: { timeoutMs?: number } = {},
): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn('/bin/sh', ['-c', command], {
      cwd,
      env: { ...process.env, CI: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: true,
    });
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
export function spaceSetup(home: string, log: Logger): NonNullable<CoreOptions['spaces']> {
  const root = join(home, 'spaces');
  mkdirSync(root, { recursive: true, mode: 0o700 });
  return {
    root,
    clone: clonefile,
    runCommand: (command, cwd) => runSetupCommand(command, cwd),
    onError: (err, context) => log.warn({ err, context }, 'space setup problem'),
  };
}
