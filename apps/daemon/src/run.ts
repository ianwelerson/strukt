import { spawn as nodeSpawn, type ChildProcess } from 'node:child_process';
import type { RunControl, RunStatus } from '@strukt/api';
import type { Logger } from '@strukt/shared';
import { trackGroup } from './groups';

/** Output lines kept per space (older ones scroll away). */
export const RUN_LINES_MAX = 2000;
/** Longest a stopped command gets to exit before it is killed. */
export const RUN_STOP_GRACE_MS = 5_000;

// eslint-disable-next-line no-control-regex
const ANSI = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07]*(\x07|\x1b\\)|\x1b[@-Z\\-_]/g;

/** Strips terminal colors and cursor moves, so output reads as plain lines. */
export const plainText = (text: string): string => text.replace(ANSI, '');

interface Run {
  command: string;
  port: number | null;
  child: ChildProcess | null;
  state: RunStatus['state'];
  exitCode: number | null;
  startedAt: number;
  lines: { seq: number; text: string }[];
  seq: number;
  /** The unfinished last line. */
  partial: string;
  stopping: boolean;
  exited: Promise<void>;
}

const IDLE: RunStatus = {
  state: 'idle',
  command: null,
  port: null,
  pid: null,
  exitCode: null,
  startedAt: null,
  lines: [],
  lastSeq: 0,
};

/**
 * A space's run command (the project's `commands.run`, such as `pnpm dev`): started in the
 * space's folder with its ports, its output kept for the editor's Run tab, stopped with its
 * whole process group. One per space; the daemon stops them all when it stops.
 */
export function createRunManager(options: { log: Logger; spawn?: typeof nodeSpawn }): RunControl {
  const spawn = options.spawn ?? nodeSpawn;
  const runs = new Map<string, Run>();

  const add = (run: Run, text: string) => {
    const chunk = run.partial + plainText(text).replace(/\r(?!\n)/g, '\n');
    const parts = chunk.split(/\r?\n/);
    run.partial = parts.pop() ?? '';
    for (const line of parts) run.lines.push({ seq: ++run.seq, text: line });
    if (run.lines.length > RUN_LINES_MAX) run.lines.splice(0, run.lines.length - RUN_LINES_MAX);
  };

  const signal = (child: ChildProcess, sig: NodeJS.Signals) => {
    try {
      if (child.pid) process.kill(-child.pid, sig);
      else child.kill(sig);
    } catch {
      child.kill(sig);
    }
  };

  function status(spaceId: string, afterSeq = 0): RunStatus {
    const run = runs.get(spaceId);
    if (!run) return IDLE;
    const lines = run.lines.filter((l) => l.seq > afterSeq);
    if (run.partial && run.state !== 'running') lines.push({ seq: run.seq + 1, text: run.partial });
    return {
      state: run.state,
      command: run.command,
      port: run.port,
      pid: run.child?.pid ?? null,
      exitCode: run.exitCode,
      startedAt: run.startedAt,
      lines,
      lastSeq: run.seq,
    };
  }

  async function stop(spaceId: string): Promise<RunStatus> {
    const run = runs.get(spaceId);
    if (!run?.child || run.state !== 'running') return status(spaceId);
    run.stopping = true;
    const child = run.child;
    const deadline = Date.now() + RUN_STOP_GRACE_MS;
    const timer = setTimeout(() => signal(child, 'SIGKILL'), RUN_STOP_GRACE_MS);
    signal(child, 'SIGTERM');
    await run.exited;
    clearTimeout(timer);
    // The shell can exit before what it started (a server, `sleep … &`): stopped means the whole
    // group is gone, so wait for it, and kill what is left at the grace's end.
    if (child.pid) await groupGone(child.pid, deadline);
    return status(spaceId);
  }

  function start(spaceId: string, input: { command: string; cwd: string; port: number | null }): RunStatus {
    const current = runs.get(spaceId);
    if (current?.state === 'running') return status(spaceId);
    const env: NodeJS.ProcessEnv = { ...process.env, STRUKT_SPACE_ID: spaceId, FORCE_COLOR: '0' };
    if (input.port) env.PORT = String(input.port);
    let resolveExit!: () => void;
    const run: Run = {
      command: input.command,
      port: input.port,
      child: null,
      state: 'running',
      exitCode: null,
      startedAt: Date.now(),
      lines: [],
      seq: current?.seq ?? 0,
      partial: '',
      stopping: false,
      exited: new Promise<void>((resolve) => (resolveExit = resolve)),
    };
    runs.set(spaceId, run);
    add(run, `$ ${input.command}\n`);
    const child = spawn('/bin/sh', ['-c', input.command], {
      cwd: input.cwd,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      // Its own process group, so Stop also stops what it started (a dev server's workers).
      detached: true,
    });
    run.child = child;
    child.stdout?.on('data', (chunk: Buffer) => add(run, chunk.toString('utf8')));
    child.stderr?.on('data', (chunk: Buffer) => add(run, chunk.toString('utf8')));
    child.once('error', (error) => {
      add(run, `${error.message}\n`);
      run.state = 'failed';
      run.child = null;
      resolveExit();
    });
    child.once('close', (code, sig) => {
      if (run.partial) add(run, '\n');
      run.exitCode = code;
      run.state = run.stopping ? 'stopped' : code === 0 ? 'exited' : 'failed';
      add(run, run.stopping ? 'Stopped.\n' : sig ? `Ended by ${sig}.\n` : `Exited with ${code}.\n`);
      run.child = null;
      resolveExit();
    });
    trackGroup(child);
    options.log.info({ spaceId, pid: child.pid }, 'run command started');
    return status(spaceId);
  }

  return {
    start,
    stop,
    status,
    async restart(spaceId, input) {
      await stop(spaceId);
      return start(spaceId, input);
    },
    async stopAll() {
      await Promise.all([...runs.keys()].map((id) => stop(id)));
    },
  };
}

/** Whether any process of the group still runs. */
function groupAlive(pgid: number): boolean {
  try {
    process.kill(-pgid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Waits until a process group is gone, killing it at `deadline` if it is still there. */
async function groupGone(pgid: number, deadline: number): Promise<void> {
  while (groupAlive(pgid)) {
    if (Date.now() >= deadline) {
      try {
        process.kill(-pgid, 'SIGKILL');
      } catch {
        return;
      }
      // A killed group goes at once, but give the kernel a moment to reap it.
      for (let i = 0; i < 50 && groupAlive(pgid); i++) await new Promise((r) => setTimeout(r, 20));
      return;
    }
    await new Promise((r) => setTimeout(r, 20));
  }
}
