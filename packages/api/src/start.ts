import { isEngineHelper, StruktError, struktHome, struktPaths, type StruktPaths } from '@strukt/shared';
import { spawn } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { createDaemonClient, type DaemonClient } from './client';
import { readRuntimeInfo, type RuntimeInfo } from './runtime';

/** The daemon exits with this code when another instance already runs. */
export const EXIT_ALREADY_RUNNING = 3;

export interface Connection {
  client: DaemonClient;
  info: RuntimeInfo;
}

/**
 * What answers on the socket now:
 * - `up`: the daemon answered its health check.
 * - `busy`: its process is alive and has the socket but didn't answer in time (a long call, a
 *   slow disk). It is not dead, so nothing should start a second one.
 * - `starting`: a live process holds the lock and hasn't opened the socket yet, or a new start
 *   answered with a token its runtime file doesn't have yet.
 * - `none`: nothing runs (no runtime file, a dead pid, a refused or missing socket).
 */
export type DaemonProbe =
  | { state: 'up'; connection: Connection }
  | { state: 'busy'; pid: number }
  | { state: 'starting'; pid: number }
  | { state: 'none' };

/** Looks at the runtime file, the lock and the socket, and says which of the four it is. */
export async function probeDaemon(
  paths: StruktPaths,
  timeoutMs = 2000,
  options: ConnectOptions = {},
): Promise<DaemonProbe> {
  const info = readRuntimeInfo(paths);
  if (info && isAlive(info.pid) && existsSync(info.socket)) {
    const client = createDaemonClient({
      socketPath: info.socket,
      token: info.token,
      ...(options.onDisconnect ? { onDisconnect: options.onDisconnect } : {}),
    });
    let state: 'busy' | 'starting' | 'none' = 'none';
    try {
      const health = await Promise.race([
        client.api.health.query(),
        new Promise<'slow'>((resolve) => setTimeout(() => resolve('slow'), timeoutMs).unref()),
      ]);
      if (health === 'slow') state = 'busy';
      else if (health.ok && health.pid === info.pid) return { state: 'up', connection: { client, info } };
      // Another pid answers: a new daemon whose runtime file isn't written yet.
      else state = 'starting';
    } catch (error) {
      // Another token: a new start that hasn't written its runtime file yet. Refused or gone: none.
      if (isUnauthorized(error)) state = 'starting';
    }
    await client.close();
    if (state === 'busy') return { state, pid: info.pid };
    if (state === 'starting') return { state, pid: lockHolder(paths) ?? info.pid };
  }
  const holder = lockHolder(paths);
  return holder !== null ? { state: 'starting', pid: holder } : { state: 'none' };
}

/** Connects to the running daemon, or returns null when none answers in time. */
export async function connectDaemon(
  paths: StruktPaths,
  timeoutMs = 2000,
  options: ConnectOptions = {},
): Promise<Connection | null> {
  const probe = await probeDaemon(paths, timeoutMs, options);
  return probe.state === 'up' ? probe.connection : null;
}

/** The live process named in the lock file, if any. The daemon writes its pid there. */
export function lockHolder(paths: Pick<StruktPaths, 'lock'>): number | null {
  try {
    const pid = Number.parseInt(readFileSync(paths.lock, 'utf8').trim(), 10);
    return Number.isInteger(pid) && pid > 0 && pid !== process.pid && isAlive(pid) ? pid : null;
  } catch {
    return null;
  }
}

const LOST_CODES = new Set(['ENOENT', 'ECONNREFUSED', 'ECONNRESET', 'EPIPE', 'ENOTSOCK']);

/**
 * Whether an error means the daemon a client knew is gone: its socket is missing or refuses, or
 * it answers with another token (it restarted). A slow or failed call is not.
 */
export function connectionLost(error: unknown): boolean {
  if (isUnauthorized(error)) return true;
  let e: unknown = error;
  for (let depth = 0; e && depth < 6; depth++) {
    const code = (e as NodeJS.ErrnoException).code;
    if (typeof code === 'string' && LOST_CODES.has(code)) return true;
    e = (e as { cause?: unknown }).cause;
  }
  return false;
}

function isUnauthorized(error: unknown): boolean {
  const data = (error as { data?: { httpStatus?: number; code?: string } } | null)?.data;
  return data?.httpStatus === 401 || data?.code === 'UNAUTHORIZED';
}

export interface ConnectOptions {
  /** Called when the connection's event stream closes (the daemon stopped, or a new one runs). */
  onDisconnect?: () => void;
}

export interface EnsureDaemonOptions extends ConnectOptions {
  /** Data folder; defaults to $STRUKT_HOME or Application Support. */
  home?: string;
  /** The daemon's entry file (`apps/daemon/src/main.ts` in dev, a bundled .js in the app). */
  entry: string;
  /**
   * The runtime to start it with: the engine helper in a packaged app (ADR 0024). Defaults to
   * the current one; inside Electron that is Electron itself, run as plain Node
   * (ELECTRON_RUN_AS_NODE).
   */
  execPath?: string;
  /** `execPath` is an Electron binary (true by default when running inside Electron). */
  electron?: boolean;
  /** Extra environment for the daemon. */
  env?: NodeJS.ProcessEnv;
  /** Path to the TypeScript loader (tsx) for .ts entries; found automatically when omitted. */
  loader?: string;
  /**
   * The longest it waits for a daemon that is starting or busy (default 2 minutes). It gives up
   * at once when the daemon it started exits and nothing else runs.
   */
  timeoutMs?: number;
}

export interface EnsuredDaemon extends Connection {
  /** True when this call started it, false when it was already running. */
  started: boolean;
}

/** Arguments that let Node run a TypeScript entry (dev); bundled .js entries need none. */
function loaderArgs(entry: string, loader?: string): string[] {
  if (!/\.[cm]?ts$/.test(entry)) return [];
  // Bundled callers (the Electron main process) have no import.meta.url, so they pass the loader.
  const tsx = loader ?? createRequire(import.meta.url).resolve('tsx');
  return ['--import', pathToFileURL(tsx).href];
}

/**
 * The daemon's environment. The engine helper is plain Node, so it is kept from `NODE_OPTIONS`
 * the way the app binary's fuse keeps the app from it: nothing in the environment adds code to
 * the engine.
 */
export function daemonEnv(
  execPath: string,
  home: string,
  options: Pick<EnsureDaemonOptions, 'env' | 'electron' | 'execPath'>,
  base: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  const electron = options.electron ?? (!options.execPath && Boolean(process.versions.electron));
  const env: NodeJS.ProcessEnv = { ...base, ...options.env, STRUKT_HOME: home };
  if (electron) env.ELECTRON_RUN_AS_NODE = '1';
  else delete env.ELECTRON_RUN_AS_NODE;
  if (isEngineHelper(execPath)) delete env.NODE_OPTIONS;
  return env;
}

/**
 * Returns a connection to the daemon, starting it first when nothing runs. The daemon runs
 * detached in its own process group, so it keeps running after the app or CLI that started it
 * quits. A daemon that is starting or busy is waited for, never replaced.
 */
export async function ensureDaemon(options: EnsureDaemonOptions): Promise<EnsuredDaemon> {
  const home = options.home ?? struktHome(options.env ?? process.env);
  const paths = struktPaths(home);
  const timeoutMs = options.timeoutMs ?? 120_000;
  const deadline = Date.now() + timeoutMs;
  let child: Started | null = null;
  let startingSince: number | null = null;
  let probe = await probeDaemon(paths, 2000, options);
  while (probe.state !== 'up') {
    const now = Date.now();
    startingSince = probe.state === 'starting' ? (startingSince ?? now) : null;
    // The one this call started failed: with nothing else running, there is no point waiting.
    if (probe.state === 'none' && child?.exitCode != null && child.exitCode !== EXIT_ALREADY_RUNNING) break;
    // Start one when nothing runs, or when "starting" lasts too long (a reused pid in an old lock
    // file). A daemon started when one already runs finds the lock taken and exits without harm.
    const stuck = startingSince !== null && now - startingSince > STARTING_PATIENCE_MS;
    if ((probe.state === 'none' || stuck) && (!child || (child.exitCode !== null && now - child.at > 1000))) {
      child = spawnDaemon(options, paths, home);
      startingSince = null;
    }
    if (Date.now() >= deadline) break;
    await new Promise((r) => setTimeout(r, probe.state === 'busy' ? 500 : 100));
    // A busy daemon gets longer to answer each time, so a long call isn't taken for a dead one.
    probe = await probeDaemon(paths, probe.state === 'busy' ? 5000 : 1000, options);
  }
  if (probe.state === 'up') return { ...probe.connection, started: probe.connection.info.pid === child?.pid };
  const exitCode = child?.exitCode ?? null;
  const log = `${paths.logs}/daemon.out`;
  throw new StruktError(
    'UNAVAILABLE',
    exitCode !== null && exitCode !== EXIT_ALREADY_RUNNING
      ? `The daemon stopped right after starting (exit code ${exitCode}). Its log: ${log}`
      : probe.state === 'busy'
        ? `The daemon (pid ${probe.pid}) runs but didn't answer within ${Math.round(timeoutMs / 1000)} s. Its log: ${log}`
        : `The daemon didn't answer within ${Math.round(timeoutMs / 1000)} s. Its log: ${log}`,
    { details: { tail: tail(log) } },
  );
}

/** A lock held this long by a process that never opens the socket is not a daemon starting. */
const STARTING_PATIENCE_MS = 15_000;

interface Started {
  pid: number | undefined;
  exitCode: number | null;
  /** When it was started. */
  at: number;
}

/** Starts the daemon detached, its output in daemon.out, and keeps track of how it exits. */
function spawnDaemon(options: EnsureDaemonOptions, paths: StruktPaths, home: string): Started {
  mkdirSync(paths.logs, { recursive: true, mode: 0o700 });
  const out = openSync(`${paths.logs}/daemon.out`, 'a', 0o600);
  const execPath = options.execPath ?? process.execPath;
  const child = spawn(execPath, [...loaderArgs(options.entry, options.loader), options.entry], {
    detached: true,
    stdio: ['ignore', out, out],
    cwd: home,
    env: daemonEnv(execPath, home, options),
  });
  closeSync(out);
  const started: Started = { pid: child.pid, exitCode: null, at: Date.now() };
  child.once('exit', (code) => {
    started.exitCode = code ?? 1;
  });
  child.once('error', () => {
    started.exitCode ??= 1;
  });
  child.unref();
  return started;
}

/** Asks the running daemon to stop and waits until its process is gone. Returns false if none ran. */
export async function stopDaemon(paths: StruktPaths, timeoutMs = 10_000): Promise<boolean> {
  const connection = await connectDaemon(paths);
  if (!connection) return false;
  const { client, info } = connection;
  try {
    await client.api.daemon.stop.mutate();
  } finally {
    await client.close();
  }
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!isAlive(info.pid)) return true;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new StruktError(
    'UNAVAILABLE',
    `The daemon (pid ${info.pid}) is still running after ${timeoutMs / 1000} s.`,
  );
}

export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function tail(file: string): string {
  try {
    return readFileSync(file, 'utf8').split('\n').slice(-20).join('\n');
  } catch {
    return '';
  }
}
