/**
 * Starting `codex app-server` (D25.2, D25.4): in a process group of its own with the watcher that
 * stops the group when the engine goes, under `sandbox-exec` when the session has a profile, with
 * stdin and stdout carrying the protocol. No secret is ever in its arguments or environment: the
 * key reaches it over the protocol (D25.6).
 */
import { SANDBOX_EXEC } from '@strukt/policy';
import { killGroup, LIFELINE_FD, reaperArgv } from '@strukt/providers';
import { spawn, type ChildProcess } from 'node:child_process';
import type { Readable, Writable } from 'node:stream';

export interface CodexProcess {
  child: ChildProcess;
  stdout: Readable;
  stdin: Writable;
  /** The last lines it wrote to stderr, to say why it didn't start. */
  stderr(): string[];
  /** Stops it and everything in its group. */
  stop(): void;
}

export interface SpawnCodexOptions {
  command: string;
  args: readonly string[];
  cwd: string;
  env: Record<string, string>;
  /** The session's Seatbelt profile. */
  profile?: string;
}

export type SpawnCodex = (o: SpawnCodexOptions) => CodexProcess;

const TAIL = 20;

export const spawnCodex: SpawnCodex = (o) => {
  const [program, programArgs] =
    o.profile === undefined
      ? [o.command, [...o.args]]
      : [SANDBOX_EXEC, ['-p', o.profile, o.command, ...o.args]];
  const [command, argv] = reaperArgv(program, programArgs);
  const stdio: ('pipe' | 'ignore')[] = ['pipe', 'pipe', 'pipe', 'ignore', 'pipe'];
  const child = spawn(command, argv, { cwd: o.cwd, env: o.env, stdio, detached: true });
  // The engine's end of the lifeline: held open, never written. It closes with the engine.
  const lifeline = child.stdio[LIFELINE_FD] as Writable | null;
  lifeline?.on('error', () => {});
  const tail: string[] = [];
  child.stderr!.setEncoding('utf8');
  child.stderr!.on('data', (chunk: string) => {
    for (const line of chunk.split('\n')) if (line.trim()) tail.push(line);
    tail.splice(0, Math.max(0, tail.length - TAIL));
  });
  child.stdin!.on('error', () => {});
  child.once('exit', () => {
    killGroup(child.pid);
    lifeline?.destroy();
  });
  return {
    child,
    stdout: child.stdout!,
    stdin: child.stdin!,
    stderr: () => [...tail],
    stop() {
      killGroup(child.pid);
      setTimeout(() => killGroup(child.pid, 'SIGKILL'), 2000).unref();
      lifeline?.destroy();
    },
  };
};
