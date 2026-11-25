/**
 * An ACP agent's terminal sign-in (D26.5, ADR 0050): Strukt opens Terminal with the agent's own
 * sign-in command, outside the sandbox, after you confirm. The agent keeps its sign-in in its own
 * state folder. Strukt never sees what you type and never reads the result.
 */
import { execFile } from 'node:child_process';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { shellQuote } from './permit';

export interface SignInCommand {
  command: string;
  args: string[];
  env: Record<string, string>;
}

const VAR = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** The script Terminal runs: the command with its environment, then a line saying it's done. */
export function signInScript(c: SignInCommand, displayName: string): string {
  const env = Object.entries(c.env).filter(([k]) => VAR.test(k));
  const line = [
    ...(env.length ? ['env', ...env.map(([k, v]) => shellQuote(`${k}=${v}`))] : []),
    shellQuote(c.command),
    ...c.args.map(shellQuote),
  ].join(' ');
  return [
    '#!/bin/sh',
    `# Signing in to ${displayName.replace(/[\r\n]/g, ' ')}, started by Strukt.`,
    'rm -f "$0"',
    'cd "$HOME" || exit 1',
    line,
    `echo`,
    `echo ${shellQuote(`Done. You can close this window and go back to Strukt.`)}`,
  ].join('\n');
}

export type OpenTerminal = (scriptPath: string) => Promise<void>;

/** Opens a script in macOS Terminal. */
export const openInTerminal: OpenTerminal = (scriptPath) =>
  new Promise((resolve, reject) =>
    execFile('/usr/bin/open', ['-a', 'Terminal', scriptPath], (e) => (e ? reject(e) : resolve())),
  );

/**
 * Writes the sign-in script to a private folder (0700, the script 0700, removed by the script
 * itself once it starts) and opens it in Terminal.
 */
export async function runSignInInTerminal(
  c: SignInCommand,
  displayName: string,
  open: OpenTerminal = openInTerminal,
): Promise<void> {
  const dir = mkdtempSync(path.join(tmpdir(), 'strukt-signin-'));
  chmodSync(dir, 0o700);
  const file = path.join(dir, 'sign-in.command');
  writeFileSync(file, signInScript(c, displayName), { mode: 0o700 });
  try {
    await open(file);
  } catch (error) {
    rmSync(dir, { recursive: true, force: true });
    throw error;
  }
}
