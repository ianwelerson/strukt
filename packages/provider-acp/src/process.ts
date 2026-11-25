/**
 * Starting an ACP agent's program: in a process group of its own with the watcher that stops the
 * group when the engine goes, under `sandbox-exec` when the session has a profile, with stdin and
 * stdout carrying the protocol. Secrets reach it only in its environment.
 */
import { killGroup, LIFELINE_FD, reaperArgv } from '@strukt/providers';
import { ndJsonStream, type Stream } from '@agentclientprotocol/sdk/unstable';
import { spawn, type ChildProcess } from 'node:child_process';
import { Readable, Writable } from 'node:stream';
import { SANDBOX_EXEC } from './client';

/** Names of variables that hold secrets: never passed on from the engine's own environment. */
const SECRET_NAME = /KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|COOKIE|SESSION_ID|AUTH/i;

/**
 * Names that match `SECRET_NAME` but hold a path, not a secret: a cloud sign-in file the agent
 * reads itself (Google Vertex). Passed on.
 */
const NOT_SECRET = new Set(['GOOGLE_APPLICATION_CREDENTIALS']);

/**
 * Variables that make an agent approve every tool call or change its own approval mode. Strukt
 * decides approvals, so the engine's environment never sets them.
 */
const LOOSENS_APPROVALS = new Set(['COPILOT_ALLOW_ALL', 'GOOSE_MODE']);

/**
 * The engine's environment without its secrets, for an agent or a command it runs. Strukt's own
 * variables (the engine's socket and home) stay out too.
 */
export function cleanEnv(env: Readonly<Record<string, string | undefined>>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined || k.startsWith('STRUKT_') || k === 'ELECTRON_RUN_AS_NODE') continue;
    if (SECRET_NAME.test(k) && !NOT_SECRET.has(k)) continue;
    if (LOOSENS_APPROVALS.has(k)) continue;
    out[k] = v;
  }
  return out;
}

export interface AgentProcess {
  child: ChildProcess;
  stream: Stream;
  /** The last lines it wrote to stderr, to say why it didn't start. */
  stderr(): string[];
  /** Stops it and everything in its group. */
  stop(): void;
}

export interface SpawnAgentOptions {
  command: string;
  args: readonly string[];
  cwd: string;
  env: Record<string, string>;
  /** The session's Seatbelt profile. */
  profile?: string;
}

export type SpawnAgent = (o: SpawnAgentOptions) => AgentProcess;

const TAIL = 20;

export const spawnAgent: SpawnAgent = (o) => {
  const [agent, agentArgs] =
    o.profile === undefined
      ? [o.command, [...o.args]]
      : [SANDBOX_EXEC, ['-p', o.profile, o.command, ...o.args]];
  const [command, argv] = reaperArgv(agent, agentArgs);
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
  const stream = ndJsonStream(
    Writable.toWeb(child.stdin!) as WritableStream<Uint8Array>,
    Readable.toWeb(child.stdout!) as ReadableStream<Uint8Array>,
  );
  return {
    child,
    stream,
    stderr: () => [...tail],
    stop() {
      killGroup(child.pid);
      setTimeout(() => killGroup(child.pid, 'SIGKILL'), 2000).unref();
      lifeline?.destroy();
    },
  };
};
