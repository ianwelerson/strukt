/**
 * Shortcuts for focus (D36.17): listed and run with execFile and arguments, never a shell, so a
 * name can't carry a command. Focus only runs a name `shortcuts list` gave back.
 */
import { execFile } from 'node:child_process';

const SHORTCUTS = '/usr/bin/shortcuts';

function run(args: string[], timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(SHORTCUTS, args, { timeout: timeoutMs, maxBuffer: 1024 * 1024 }, (error, stdout) =>
      error ? reject(error) : resolve(String(stdout)),
    );
  });
}

export const shortcuts = {
  async list(): Promise<string[]> {
    return (await run(['list'], 10_000))
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean)
      .slice(0, 1000);
  },
  async run(name: string): Promise<void> {
    await run(['run', name], 30_000);
  },
};
