/**
 * The local CI runner (D10.2): runs a project's checks on one exact commit of a space.
 *
 * - The worktree must be at that commit with no uncommitted changes to tracked files, so what
 *   passes is exactly what gets pushed. If the branch moves while checks run, the run is void.
 * - Each command runs in its own process group, so stopping it stops everything it started.
 * - A command is stopped after 30 minutes, or after 5 minutes without output (the project's
 *   settings can change both, per run).
 * - A check that rewrites tracked files (a formatter, a codegen step) is reported.
 * - Checks run the space's code, which the agent wrote: the daemon runs them under the same OS
 *   sandbox as the agent and without host credentials in their environment (D19.4).
 */
import type { CheckCommandResult } from '@strukt/db';
import { dirtyFiles, headSha } from '@strukt/git';
import { spawn } from 'node:child_process';
import { homedir } from 'node:os';
import { explainSandboxDenial } from '@strukt/shared';

export interface LocalCiOptions {
  /** Longest a command may run. Default 30 minutes. */
  timeoutMs?: number;
  /** Longest a command may run without printing anything. Default 5 minutes. */
  silenceMs?: number;
  /** Between asking a command to stop and making it. Default 5 s. */
  killGraceMs?: number;
  /** Extra environment for the checks (ports, test thread limits). */
  env?: Record<string, string>;
  /** Variables removed from the inherited environment (host tokens, the AI key). */
  dropEnv?: readonly string[];
  /**
   * Wraps each command for the request it belongs to (the OS sandbox): gets `/bin/sh -c …` as
   * an argv and returns the argv to run instead. Throwing fails the run before anything runs.
   */
  wrap?: (
    req: LocalCiRequest,
    argv: readonly string[],
  ) => { command: string; args: string[]; env?: Readonly<Record<string, string>> };
}

export interface LocalCiRequest {
  cwd: string;
  sha: string;
  commands: readonly string[];
  /** Aborting stops the running command and everything it started. */
  signal?: AbortSignal;
  /** Called as each command starts and ends. */
  onUpdate?: (commands: CheckCommandResult[]) => void;
  /**
   * The space the checks are for. Its marker (STRUKT_SPACE_ID, STRUKT_PROCESS=checks) goes on
   * every command, so the memory governor counts them toward the space.
   */
  spaceId?: string;
  /** This run's longest time per command, over the runner's default (the project's setting). */
  timeoutMs?: number;
  /** This run's longest time per command without output, over the runner's default. */
  silenceMs?: number;
}

export interface LocalCiResult {
  status: 'passed' | 'failed' | 'stopped' | 'timed_out' | 'error';
  commands: CheckCommandResult[];
  /** Tracked files a check changed. */
  rewrote: string[];
  error?: string;
}

const TAIL = 4000;

function stopGroup(pid: number | undefined, signal: NodeJS.Signals) {
  if (!pid) return;
  try {
    process.kill(-pid, signal);
  } catch {
    // Already gone.
  }
}

/** Runs one command in its own process group. */
type RunOpts = Required<Pick<LocalCiOptions, 'timeoutMs' | 'silenceMs' | 'killGraceMs'>> & {
  env: Record<string, string | undefined>;
};

/** The daemon's environment without the variables the checks must not inherit. */
export function checksEnv(
  base: Readonly<Record<string, string | undefined>>,
  drop: readonly string[],
): Record<string, string | undefined> {
  const out = { ...base };
  for (const name of drop) delete out[name];
  return out;
}

function runOne(
  argv: { command: string; args: string[] },
  cwd: string,
  opts: RunOpts,
  signal: AbortSignal | undefined,
): Promise<Omit<CheckCommandResult, 'command'>> {
  return new Promise((resolve) => {
    const started = Date.now();
    const child = spawn(argv.command, argv.args, {
      cwd,
      env: opts.env,
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: true,
    });
    let tail = '';
    let why: { status: CheckCommandResult['status']; reason: string } | null = null;
    let killTimer: ReturnType<typeof setTimeout> | undefined;
    const stop = (status: CheckCommandResult['status'], reason: string) => {
      if (why) return;
      why = { status, reason };
      stopGroup(child.pid, 'SIGTERM');
      killTimer = setTimeout(() => stopGroup(child.pid, 'SIGKILL'), opts.killGraceMs);
    };
    let silence = setTimeout(
      () => stop('timed_out', `no output for ${Math.round(opts.silenceMs / 60_000)} minutes`),
      opts.silenceMs,
    );
    const total = setTimeout(
      () => stop('timed_out', `still running after ${Math.round(opts.timeoutMs / 60_000)} minutes`),
      opts.timeoutMs,
    );
    const keep = (chunk: Buffer) => {
      tail = (tail + chunk.toString('utf8')).slice(-TAIL);
      clearTimeout(silence);
      silence = setTimeout(
        () => stop('timed_out', `no output for ${Math.round(opts.silenceMs / 60_000)} minutes`),
        opts.silenceMs,
      );
    };
    child.stdout.on('data', keep);
    child.stderr.on('data', keep);
    const onAbort = () => stop('stopped', 'stopped by you');
    if (signal?.aborted) onAbort();
    signal?.addEventListener('abort', onAbort, { once: true });
    const finish = (code: number | null) => {
      clearTimeout(silence);
      clearTimeout(total);
      signal?.removeEventListener('abort', onAbort);
      // Whatever the command left running in its group goes too.
      stopGroup(child.pid, 'SIGKILL');
      clearTimeout(killTimer);
      const base = { exitCode: code, durationMs: Date.now() - started, tail: tail.trim() };
      if (why) resolve({ ...base, status: why.status, reason: why.reason });
      else resolve({ ...base, status: code === 0 ? 'passed' : 'failed' });
    };
    child.on('error', (e) => {
      tail = `${tail}\n${e.message}`.slice(-TAIL);
      finish(null);
    });
    child.on('close', (code) => finish(code));
  });
}

export function createLocalCi(options: LocalCiOptions = {}) {
  const opts = {
    timeoutMs: options.timeoutMs ?? 30 * 60_000,
    silenceMs: options.silenceMs ?? 5 * 60_000,
    killGraceMs: options.killGraceMs ?? 5000,
    env: options.env ?? {},
  };
  const inherited = () => checksEnv(process.env, options.dropEnv ?? []);
  return async function run(req: LocalCiRequest): Promise<LocalCiResult> {
    const results: CheckCommandResult[] = req.commands.map((command) => ({
      command,
      status: 'queued',
      exitCode: null,
      durationMs: 0,
      tail: '',
    }));
    const head = await headSha(req.cwd);
    if (head !== req.sha)
      return {
        status: 'error',
        commands: results,
        rewrote: [],
        error: `The space is at ${head?.slice(0, 7) ?? 'no commit'}, not ${req.sha.slice(0, 7)}.`,
      };
    const dirty = await dirtyFiles(req.cwd);
    if (dirty.length)
      return {
        status: 'error',
        commands: results,
        rewrote: [],
        error: `Checks run on the exact commit, and ${dirty.length === 1 ? `${dirty[0]} has` : `${dirty.length} files have`} uncommitted changes. Commit or discard them first.`,
      };
    let status: LocalCiResult['status'] = 'passed';
    for (const [i, command] of req.commands.entries()) {
      if (status !== 'passed') {
        results[i] = { ...results[i]!, status: 'skipped' };
        continue;
      }
      results[i] = { ...results[i]!, status: 'running' };
      req.onUpdate?.(results.map((r) => ({ ...r })));
      const env = {
        ...inherited(),
        CI: '1',
        ...opts.env,
        ...(req.spaceId ? { STRUKT_SPACE_ID: req.spaceId, STRUKT_PROCESS: 'checks' } : {}),
      };
      const shell = ['/bin/sh', '-c', command];
      let argv: { command: string; args: string[]; env?: Readonly<Record<string, string>> };
      try {
        argv = options.wrap ? options.wrap(req, shell) : { command: shell[0]!, args: shell.slice(1) };
      } catch (error) {
        return {
          status: 'error',
          commands: results,
          rewrote: [],
          error: `The checks can't run safely here: ${error instanceof Error ? error.message : String(error)}`,
        };
      }
      const r = await runOne(
        argv,
        req.cwd,
        {
          ...opts,
          ...(req.timeoutMs ? { timeoutMs: req.timeoutMs } : {}),
          ...(req.silenceMs ? { silenceMs: req.silenceMs } : {}),
          env: { ...env, ...argv.env },
        },
        req.signal,
      );
      // What the sandbox blocked, said at the end of the output where you (and the agent) look.
      const denied = r.status === 'failed' && options.wrap ? explainSandboxDenial(r.tail, homedir()) : null;
      results[i] = {
        command,
        ...r,
        ...(denied ? { tail: `${r.tail}\nStrukt: ${denied}`.slice(-TAIL) } : {}),
      };
      if (r.status !== 'passed')
        status = r.status === 'stopped' ? 'stopped' : r.status === 'timed_out' ? 'timed_out' : 'failed';
      req.onUpdate?.(results.map((x) => ({ ...x })));
    }
    const rewrote = await dirtyFiles(req.cwd);
    const after = await headSha(req.cwd);
    if (after !== req.sha)
      return {
        status: 'error',
        commands: results,
        rewrote,
        error: `The branch moved to ${after?.slice(0, 7) ?? 'nothing'} while the checks ran. Run them again on the new commit.`,
      };
    return { status, commands: results, rewrote };
  };
}
export type LocalCi = ReturnType<typeof createLocalCi>;

/** A project's checks setting as separate commands: one per line. */
export function checkCommands(setting: string | undefined): string[] {
  return (setting ?? '')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'));
}
