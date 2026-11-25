import { agentExtensionsIn } from './agentExtensions';
import { execFileSync, spawn as nodeSpawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { join } from 'node:path';
import { newToken, type Logger } from '@strukt/shared';
import {
  archiveDirs,
  bundledArchive,
  currentArch,
  ensureReh,
  type InstallOptions,
  type InstallPhase,
} from './install';
import { EDITOR_PIN, type EditorPin } from './pin';

/** What an editor frame needs to reach the running REH. */
export interface RehConnection {
  readonly port: number;
  /** `127.0.0.1:<port>` */
  readonly remoteAuthority: string;
  /** Per-start secret; every request and websocket must carry it. */
  readonly connectionToken: string;
  /** VS Code commit the server answers with; equals the pin. */
  readonly commit: string;
  readonly pid: number;
  /** Counts server starts; a new value means open frames must reconnect (new port and token). */
  readonly generation: number;
}

export type RehState = 'stopped' | 'starting' | 'running' | 'restarting' | 'failed';

export interface RehStatus {
  readonly state: RehState;
  readonly pid: number | null;
  readonly port: number | null;
  readonly restarts: number;
  readonly lastError: string | null;
  /** The running server's start count (see `RehConnection.generation`); 0 before the first. */
  readonly generation: number;
  /** Why the server last stopped on its own: idle with no editor open. */
  readonly stoppedBecause: 'idle' | null;
  /** While the server is being downloaded or unpacked, what and how far (0 to 100). */
  readonly install: { phase: InstallPhase; percent: number | null } | null;
  /** While extensions install: how many, how many are done and the one installing now. */
  readonly extensions?: { total: number; done: number; current: string | null } | null;
  /**
   * How many times an install added extensions to the server. A frame opened at a lower count
   * started without them and loads again once the installs are done; one opened later has them.
   */
  readonly extensionsRevision?: number;
}

/** Reads `GET /version` (the server's commit). Replaceable in tests. */
export type FetchVersion = (port: number, timeoutMs: number) => Promise<string>;

export const httpVersion: FetchVersion = async (port, timeoutMs) => {
  const response = await fetch(`http://127.0.0.1:${port}/version`, {
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return (await response.text()).trim();
};

export interface RehSupervisorOptions {
  /** The editor folder (`<strukt home>/editor`): installs, server data, extensions, run files. */
  root: string;
  log: Logger;
  pin?: EditorPin;
  /** Installs or checks the REH and returns its folder. Defaults to the pinned download. */
  install?: (options: InstallOptions) => Promise<{ dir: string }>;
  spawn?: typeof nodeSpawn;
  fetchVersion?: FetchVersion;
  /** Environment for the server; secrets and Node flags are stripped from it. */
  env?: NodeJS.ProcessEnv;
  startTimeoutMs?: number;
  /** How often /version is tried while the server starts. */
  startPollMs?: number;
  /** Picks the port the server is told to listen on. Default: a free one on 127.0.0.1. */
  pickPort?: () => Promise<number>;
  healthIntervalMs?: number;
  /** Failed health checks in a row before the server is restarted. */
  healthFailures?: number;
  /** Whether `pid` is a REH server (checked before stopping one left by a crash). */
  isServer?: (pid: number) => boolean;
  /** Restarts allowed within `restartWindowMs` before giving up. */
  maxRestarts?: number;
  restartWindowMs?: number;
  /**
   * Seconds the server keeps an extension host for a frame that disconnected. A sleeping frame's
   * host is freed after this. VS Code's default is 3 hours; Strukt uses 30 s.
   */
  reconnectionGraceSeconds?: number;
  /** Stop the server after this long with no editor open (no `touch()`); 0 never. 10 minutes. */
  idleStopMs?: number;
  /** How often the idle stop is checked. */
  idleCheckMs?: number;
  /**
   * True while something on the server must not be stopped with it: a space's terminal still
   * runs (R3-4). The idle stop waits until it is gone. Given the server's pid.
   */
  holdIdle?: (serverPid: number) => boolean;
  /**
   * A tarball to install from instead of downloading; by default the one shipped with the app
   * or fetched by `pnpm install` (`bundledArchive`). Null always downloads.
   */
  archive?: string | null;
}

export interface RehSupervisor {
  /** Starts the server if needed and resolves once it answers with the pinned commit. */
  start(): Promise<RehConnection>;
  /** The live connection, if the server is running. */
  connection(): RehConnection | null;
  status(): RehStatus;
  /** Stops the server and its extension hosts. */
  stop(): Promise<void>;
  /** An editor is open: keeps the server from its idle stop. */
  touch(): void;
  /** Installs the server now (from the bundled tarball when there is one), without starting it. */
  prepare(): Promise<void>;
  /**
   * Installs extensions from Open VSX (the server's only gallery) with the server's own CLI,
   * one batch at a time. Open frames see them after they reload.
   */
  installExtensions(
    ids: string[],
  ): Promise<{ installed: string[]; failed: { id: string; reason: string }[] }>;
  /** Ids of the extensions installed in the server, lowercase. */
  installedExtensions(): string[];
}

/** Reads the REH CLI's output: which extensions installed and why the others didn't. */
export function parseInstallOutput(
  ids: string[],
  output: string,
): { installed: string[]; failed: { id: string; reason: string }[] } {
  const installed = new Set<string>();
  const missing = new Set<string>();
  for (const line of output.split('\n')) {
    const ok = /Extension '([^']+)'(?: v\S+)? (?:was successfully installed|is already installed)/.exec(line);
    if (ok) installed.add(ok[1]!.toLowerCase());
    const gone = /Extension '([^']+)' not found/.exec(line);
    if (gone) missing.add(gone[1]!.toLowerCase());
  }
  const failed = ids
    .filter((id) => !installed.has(id.toLowerCase()))
    .map((id) => ({
      id,
      reason: missing.has(id.toLowerCase()) ? 'Not on Open VSX.' : "Didn't install. Try again later.",
    }));
  return { installed: ids.filter((id) => installed.has(id.toLowerCase())), failed };
}

export const DEFAULT_RECONNECTION_GRACE_SECONDS = 30;
export const DEFAULT_IDLE_STOP_MS = 10 * 60_000;

/** The env marker the governor uses to leave the editor server alone. */
export const REH_ENV_MARKER = 'STRUKT_PROCESS';

/** Drops Node flags, inherited VS Code session variables and anything that looks like a secret. */
export function serverEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) continue;
    if (key === 'NODE_OPTIONS' || key === 'ELECTRON_RUN_AS_NODE') continue;
    if (key.startsWith('VSCODE_') || key.startsWith('STRUKT_')) continue;
    if (/token|secret|password|api[-_]?key/i.test(key)) continue;
    out[key] = value;
  }
  out[REH_ENV_MARKER] = 'reh';
  return out;
}

const LISTENING = /listening on (\d{2,5})\b/;

/** A port nothing listens on right now, from the system, on 127.0.0.1. */
export function freeLocalPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.unref();
    server.once('error', reject);
    server.listen({ host: '127.0.0.1', port: 0, exclusive: true }, () => {
      const { port } = server.address() as AddressInfo;
      server.close(() => resolve(port));
    });
  });
}

/** Signals the server's whole process group: the server, its extension hosts and their tools. */
function killGroup(proc: Pick<ChildProcess, 'pid' | 'kill'>, signal: NodeJS.Signals): void {
  try {
    if (proc.pid) process.kill(-proc.pid, signal);
    else proc.kill(signal);
  } catch {
    proc.kill(signal);
  }
}

/** True when `pid` runs a REH server entry point. */
export function isRehProcess(pid: number): boolean {
  try {
    const command = execFileSync('ps', ['-o', 'command=', '-p', String(pid)], { encoding: 'utf8' });
    return command.includes('server-main.js');
  } catch {
    return false;
  }
}

/** Stops a server left behind by a daemon that crashed, if its pid file still points at one. */
export function stopStaleServer(pidFile: string, isServer: (pid: number) => boolean): boolean {
  let pid: number;
  try {
    pid = Number(readFileSync(pidFile, 'utf8').trim());
  } catch {
    return false;
  }
  rmSync(pidFile, { force: true });
  if (!Number.isInteger(pid) || pid <= 1 || !isServer(pid)) return false;
  try {
    process.kill(-pid, 'SIGTERM');
    return true;
  } catch {
    return false;
  }
}

export function createRehSupervisor(options: RehSupervisorOptions): RehSupervisor {
  const pin = options.pin ?? EDITOR_PIN;
  const log = options.log;
  const spawn = options.spawn ?? nodeSpawn;
  const fetchVersion = options.fetchVersion ?? httpVersion;
  const install = options.install ?? ensureReh;
  const startTimeoutMs = options.startTimeoutMs ?? 30_000;
  const startPollMs = options.startPollMs ?? 100;
  const healthIntervalMs = options.healthIntervalMs ?? 10_000;
  const healthFailures = options.healthFailures ?? 3;
  const maxRestarts = options.maxRestarts ?? 3;
  const restartWindowMs = options.restartWindowMs ?? 5 * 60_000;
  const runDir = join(options.root, 'run');
  const pidFile = join(runDir, 'reh.pid');
  const isServer = options.isServer ?? isRehProcess;
  const graceSeconds = options.reconnectionGraceSeconds ?? DEFAULT_RECONNECTION_GRACE_SECONDS;
  const idleStopMs = options.idleStopMs ?? DEFAULT_IDLE_STOP_MS;
  const idleCheckMs = options.idleCheckMs ?? Math.min(60_000, Math.max(10, Math.floor(idleStopMs / 4)));

  let state: RehState = 'stopped';
  let child: ChildProcess | null = null;
  let current: RehConnection | null = null;
  let starting: Promise<RehConnection> | null = null;
  let lastError: string | null = null;
  let restarts: number[] = [];
  let health: NodeJS.Timeout | null = null;
  let failedChecks = 0;
  let stopping = false;
  let generation = 0;
  let lastTouch = Date.now();
  let idleTimer: NodeJS.Timeout | null = null;
  let stoppedBecause: 'idle' | null = null;
  let installing: { phase: InstallPhase; percent: number | null } | null = null;
  let installRun: Promise<{ dir: string }> | null = null;
  let extensionRun: Promise<unknown> = Promise.resolve();
  const extensionsDir = join(options.root, 'extensions');
  const serverDataDir = join(options.root, 'server-data');
  /** Where you can put the tarball by hand when the Mac can't download it. */
  const manualDir = join(options.root, 'archives');

  /** One install at a time; `prepare()` and `start()` share it. */
  function installOnce(): Promise<{ dir: string }> {
    installRun ??= (async () => {
      const archive = options.archive === undefined ? bundledArchiveFor() : options.archive;
      try {
        return await install({
          root: options.root,
          pin,
          ...(archive ? { archive } : { manualDir }),
          onProgress: (phase, done) => {
            installing = { phase, percent: done === null ? null : Math.round(done * 100) };
          },
        });
      } finally {
        installing = null;
        installRun = null;
      }
    })();
    return installRun;
  }
  function bundledArchiveFor(): string | undefined {
    try {
      return bundledArchive(currentArch(), pin, [manualDir, ...archiveDirs()]);
    } catch {
      return undefined;
    }
  }

  function fail(message: string): never {
    lastError = message;
    throw new Error(message);
  }

  /**
   * Agent extensions (their own AI chat) never run in the editor: agents run in the space's AI
   * tab. Any that got installed, from an import or the Extensions view, are removed here.
   */
  async function removeAgentExtensions(): Promise<string[]> {
    const agents = agentExtensionsIn(extensionsDir);
    for (const id of agents) await runCli(['--uninstall-extension', id]);
    if (agents.length) log.info({ removed: agents }, 'removed agent extensions from the editor');
    return agents;
  }

  async function launch(): Promise<RehConnection> {
    const { dir } = await installOnce();
    await removeAgentExtensions().catch((e: unknown) =>
      log.warn({ err: e }, "couldn't remove agent extensions"),
    );
    mkdirSync(runDir, { recursive: true, mode: 0o700 });
    if (stopStaleServer(pidFile, isServer)) log.info('stopped an editor server left by an earlier run');
    const chosen = await (options.pickPort ?? freeLocalPort)();
    const token = newToken();
    const tokenFile = join(runDir, 'reh-token');
    writeFileSync(tokenFile, token, { mode: 0o600 });
    const args = [
      join(dir, 'out', 'server-main.js'),
      '--host=127.0.0.1',
      `--port=${chosen}`,
      `--connection-token-file=${tokenFile}`,
      '--accept-server-license-terms',
      '--telemetry-level=off',
      `--server-data-dir=${serverDataDir}`,
      `--extensions-dir=${extensionsDir}`,
      // A sleeping frame's extension host exits this long after its frame is gone.
      `--reconnection-grace-time=${graceSeconds}`,
    ];
    const proc = spawn(join(dir, 'node'), args, {
      env: serverEnv(options.env ?? process.env),
      stdio: ['ignore', 'pipe', 'pipe'],
      // Its own process group, so stopping it also stops its extension hosts and their tools.
      detached: true,
    });
    child = proc;
    proc.on('error', (error) => log.warn({ err: error.message }, 'editor server process error'));
    if (proc.pid) writeFileSync(pidFile, String(proc.pid), { mode: 0o600 });

    // Up once /version answers on the port it was given. The log line is only a fallback, for
    // a server that ended up on another port.
    const found = await new Promise<{ port: number; commit?: string }>((resolve, reject) => {
      let output = '';
      let done = false;
      const finish = (result: { port: number; commit?: string } | Error) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        if (result instanceof Error) reject(result);
        else resolve(result);
      };
      const timer = setTimeout(() => {
        finish(new Error('The editor server did not start in time.'));
      }, startTimeoutMs);
      const onData = (chunk: Buffer) => {
        output = (output + chunk.toString()).slice(-4096);
        const match = LISTENING.exec(output);
        if (match && Number(match[1]) !== chosen) finish({ port: Number(match[1]) });
      };
      proc.stdout?.on('data', onData);
      proc.stderr?.on('data', (chunk: Buffer) =>
        log.debug({ reh: chunk.toString().trim() }, 'editor server'),
      );
      proc.once('error', (error) => finish(error));
      proc.once('exit', (code) =>
        finish(new Error(`The editor server stopped while starting (exit ${code}).`)),
      );
      void (async () => {
        while (!done) {
          try {
            const commit = await fetchVersion(chosen, 1_000);
            finish({ port: chosen, commit });
            return;
          } catch {
            await new Promise((r) => setTimeout(r, startPollMs));
          }
        }
      })();
    }).catch((error: unknown) => {
      killGroup(proc, 'SIGTERM');
      throw error;
    });
    const port = found.port;

    const commit = found.commit ?? (await fetchVersion(port, 5_000).catch(() => ''));
    if (commit !== pin.commit) {
      killGroup(proc, 'SIGTERM');
      fail(
        commit
          ? "The editor server's version doesn't match the workbench, so it was stopped."
          : "The editor server didn't answer its health check.",
      );
    }
    const connection: RehConnection = {
      port,
      remoteAuthority: `127.0.0.1:${port}`,
      connectionToken: token,
      commit,
      pid: proc.pid ?? -1,
      generation: generation + 1,
    };
    proc.once('exit', (code, signal) => onExit(proc, code, signal));
    return connection;
  }

  function onExit(proc: ChildProcess, code: number | null, signal: NodeJS.Signals | null): void {
    if (proc !== child) return;
    child = null;
    current = null;
    stopHealth();
    if (stopping) return;
    log.warn({ code, signal }, 'editor server stopped unexpectedly');
    void restart('exited');
  }

  async function restart(reason: string): Promise<void> {
    const now = Date.now();
    restarts = restarts.filter((t) => now - t < restartWindowMs);
    if (restarts.length >= maxRestarts) {
      state = 'failed';
      lastError = `The editor server stopped ${restarts.length + 1} times and won't restart on its own.`;
      log.error({ reason }, 'editor server keeps failing; giving up');
      return;
    }
    restarts.push(now);
    if (child) {
      const old = child;
      child = null;
      killGroup(old, 'SIGTERM');
    }
    current = null;
    state = 'restarting';
    log.info({ reason, attempt: restarts.length }, 'restarting the editor server');
    await start().catch(() => undefined);
  }

  function startHealth(): void {
    stopHealth();
    failedChecks = 0;
    health = setInterval(() => void check(), healthIntervalMs);
    health.unref();
  }

  function stopHealth(): void {
    if (health) clearInterval(health);
    health = null;
  }

  function startIdle(): void {
    if (idleTimer || idleStopMs <= 0) return;
    idleTimer = setInterval(() => {
      if (!current || Date.now() - lastTouch < idleStopMs) return;
      // Your terminals run on the server: it stays while one does, with no editor open.
      if (options.holdIdle?.(current.pid)) return;
      log.info({ idleMs: Date.now() - lastTouch }, 'no editor open for a while; stopping the editor server');
      void stop().then(() => {
        stoppedBecause = 'idle';
      });
    }, idleCheckMs);
    idleTimer.unref();
  }

  function stopIdle(): void {
    if (idleTimer) clearInterval(idleTimer);
    idleTimer = null;
  }

  async function check(): Promise<void> {
    const connection = current;
    if (!connection) return;
    const commit = await fetchVersion(connection.port, 2_000).catch(() => '');
    if (connection !== current) return;
    if (commit === pin.commit) {
      failedChecks = 0;
      return;
    }
    failedChecks += 1;
    log.warn({ failedChecks }, 'editor server health check failed');
    if (failedChecks >= healthFailures) await restart('unhealthy');
  }

  function start(): Promise<RehConnection> {
    lastTouch = Date.now();
    if (current) return Promise.resolve(current);
    if (starting) return starting;
    stopping = false;
    if (state !== 'restarting') state = 'starting';
    starting = launch()
      .then((connection) => {
        current = connection;
        generation = connection.generation;
        state = 'running';
        lastError = null;
        stoppedBecause = null;
        lastTouch = Date.now();
        startHealth();
        startIdle();
        log.info({ port: connection.port, pid: connection.pid }, 'editor server started');
        return connection;
      })
      .catch((error: unknown) => {
        state = 'failed';
        lastError = error instanceof Error ? error.message : String(error);
        if (child) killGroup(child, 'SIGTERM');
        child = null;
        log.error({ err: lastError }, 'editor server failed to start');
        throw error;
      })
      .finally(() => {
        starting = null;
      });
    return starting;
  }

  async function stop(): Promise<void> {
    stopping = true;
    stopHealth();
    stopIdle();
    stoppedBecause = null;
    await starting?.catch(() => undefined);
    const proc = child;
    child = null;
    current = null;
    state = 'stopped';
    restarts = [];
    if (proc && proc.exitCode === null) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          killGroup(proc, 'SIGKILL');
          resolve();
        }, 5_000);
        proc.once('exit', () => {
          clearTimeout(timer);
          resolve();
        });
        killGroup(proc, 'SIGTERM');
      });
    }
    rmSync(pidFile, { force: true });
    // The server reads its token file after it starts listening, so it stays until the stop.
    rmSync(join(runDir, 'reh-token'), { force: true });
  }

  /** Runs the server's CLI (`--install-extension …`) and returns what it printed. */
  async function runCli(args: string[]): Promise<string> {
    const { dir } = await installOnce();
    const proc = spawn(
      join(dir, 'node'),
      [
        join(dir, 'out', 'server-main.js'),
        '--extensions-dir',
        extensionsDir,
        '--server-data-dir',
        serverDataDir,
        '--accept-server-license-terms',
        '--telemetry-level=off',
        ...args,
      ],
      { env: serverEnv(options.env ?? process.env), stdio: ['ignore', 'pipe', 'pipe'] },
    );
    let output = '';
    proc.stdout?.on('data', (chunk: Buffer) => (output = (output + chunk.toString()).slice(-65_536)));
    proc.stderr?.on('data', (chunk: Buffer) => (output = (output + chunk.toString()).slice(-65_536)));
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => proc.kill('SIGTERM'), 5 * 60_000);
      proc.once('error', () => {
        clearTimeout(timer);
        resolve();
      });
      proc.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
    });
    return output;
  }

  /** Extensions installing now, for the status (setup shows "3 of 9: GitLens"). */
  let extensionProgress: { total: number; done: number; current: string | null } | null = null;
  /** Counts installs that added an extension (`RehStatus.extensionsRevision`). */
  let extensionsRevision = 0;

  function installExtensions(ids: string[]) {
    const wanted = [...new Set(ids.map((id) => id.toLowerCase()))];
    const run = extensionRun.then(async () => {
      if (!wanted.length) return { installed: [], failed: [] };
      // Ones already here count as installed; the rest install one at a time, each with its
      // own time limit, so a large set never runs out of time and progress can show.
      const have = new Set(installedExtensions());
      const todo = wanted.filter((id) => !have.has(id));
      // Installed, then checked: an agent extension comes straight back out.
      const outcome = {
        installed: wanted.filter((id) => have.has(id)),
        failed: [] as { id: string; reason: string }[],
      };
      extensionProgress = { total: wanted.length, done: outcome.installed.length, current: null };
      try {
        for (const id of todo) {
          extensionProgress = { ...extensionProgress, current: id };
          const one = parseInstallOutput([id], await runCli(['--install-extension', id]));
          outcome.installed.push(...one.installed);
          outcome.failed.push(...one.failed);
          if (one.installed.length) extensionsRevision += 1;
          extensionProgress = { ...extensionProgress, done: extensionProgress.done + 1 };
        }
      } finally {
        extensionProgress = null;
      }
      const removed = new Set(await removeAgentExtensions().catch(() => [] as string[]));
      if (removed.size) {
        outcome.installed = outcome.installed.filter((id) => !removed.has(id));
        outcome.failed.push(
          ...[...removed]
            .filter((id) => wanted.includes(id))
            .map((id) => ({ id, reason: 'It runs its own AI chat. Agents run in the AI tab.' })),
        );
      }
      log.info(
        { installed: outcome.installed, failed: outcome.failed.map((f) => f.id) },
        'extensions installed',
      );
      return outcome;
    });
    extensionRun = run.catch(() => undefined);
    return run;
  }

  function installedExtensions(): string[] {
    try {
      const list = JSON.parse(readFileSync(join(extensionsDir, 'extensions.json'), 'utf8')) as unknown;
      if (!Array.isArray(list)) return [];
      return (list as { identifier?: { id?: unknown } }[])
        .map((e) => e?.identifier?.id)
        .filter((id): id is string => typeof id === 'string')
        .map((id) => id.toLowerCase());
    } catch {
      return [];
    }
  }

  return {
    start,
    stop,
    installExtensions,
    installedExtensions,
    connection: () => current,
    touch: () => {
      lastTouch = Date.now();
    },
    prepare: async () => {
      await installOnce();
    },
    status: () => ({
      state,
      pid: child?.pid ?? null,
      port: current?.port ?? null,
      restarts: restarts.length,
      lastError,
      generation: current?.generation ?? 0,
      stoppedBecause,
      install: installing,
      extensions: extensionProgress,
      extensionsRevision,
    }),
  };
}
