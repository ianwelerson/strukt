import type { ProcessDetails, ProcessEntry } from '@strukt/native-darwin';
import type { ProcessSource } from './processes';

export const MB = 1024 * 1024;

export interface FakeProcess extends ProcessEntry {
  args: string[];
  env: Record<string, string>;
}

/** An in-memory process table for tests and the simulator. Signals only change this table. */
export class FakeProcesses implements ProcessSource {
  procs = new Map<number, FakeProcess>();
  signals: { pid: number; signal: string }[] = [];
  private nextPid = 1000;

  add(p: Partial<FakeProcess> & { ppid: number; name: string }): FakeProcess {
    const pid = p.pid ?? this.nextPid++;
    const proc: FakeProcess = {
      pid,
      pgid: pid,
      startMs: 1_000 + pid,
      stopped: false,
      footprint: 10 * MB,
      cpuNs: 0,
      args: [p.name],
      env: {},
      ...p,
    };
    this.procs.set(pid, proc);
    return proc;
  }

  list(): ProcessEntry[] {
    return [...this.procs.values()].map((p) => ({
      pid: p.pid,
      ppid: p.ppid,
      pgid: p.pgid,
      startMs: p.startMs,
      stopped: p.stopped,
      name: p.name,
      footprint: p.footprint,
      cpuNs: p.cpuNs,
    }));
  }

  details(pid: number): ProcessDetails | null {
    const p = this.procs.get(pid);
    return p ? { args: [...p.args], env: { ...p.env } } : null;
  }

  signal(pid: number, signal: NodeJS.Signals): void {
    const p = this.procs.get(pid);
    if (!p) throw Object.assign(new Error('ESRCH'), { code: 'ESRCH' });
    this.signals.push({ pid, signal });
    if (signal === 'SIGSTOP') p.stopped = true;
    else if (signal === 'SIGCONT') p.stopped = false;
    else if (signal === 'SIGKILL' || signal === 'SIGTERM') this.remove(pid);
  }

  remove(pid: number): void {
    this.procs.delete(pid);
    // Orphans go to launchd, like on a real Mac.
    for (const p of this.procs.values()) if (p.ppid === pid) p.ppid = 1;
  }
}

export const SELF = 500;

/** A daemon, one agent for `spaceId` with a shell running `cmd`, and a heavy child under it. */
export function spaceWithTool(
  t: FakeProcesses,
  spaceId: string,
  cmd = 'pnpm vitest run',
  bytes = 600 * MB,
): { agent: FakeProcess; shell: FakeProcess; heavy: FakeProcess } {
  if (!t.procs.has(SELF)) t.add({ pid: SELF, ppid: 1, name: 'node', footprint: 120 * MB });
  const env = { STRUKT_SPACE_ID: spaceId };
  const agent = t.add({
    ppid: SELF,
    name: 'claude',
    env,
    footprint: 300 * MB,
    args: ['claude', '--output-format'],
  });
  const shell = t.add({
    ppid: agent.pid,
    name: 'zsh',
    env,
    footprint: 4 * MB,
    args: ['/bin/zsh', '-c', '-l', `source /tmp/snapshot.sh && eval '${cmd}' < /dev/null && pwd -P`],
  });
  const heavy = t.add({ ppid: shell.pid, name: 'node', env, footprint: bytes, args: cmd.split(' ') });
  return { agent, shell, heavy };
}

/** One queued piece of work: an agent that sets up, then runs a heavy test command. */
export interface SimJob {
  title: string;
  projectId: string;
  /** How long setup takes before the tool run starts. */
  setupMs: number;
  /** The test run's footprint once it has ramped up. */
  peakBytes: number;
  /** Time to reach the peak. */
  rampMs: number;
  /** Running (not frozen) time the test run needs to finish. */
  workMs: number;
  /** Start by hand (skips the queue) instead of queueing it. */
  manual?: boolean;
}

interface SimRun {
  job: SimJob;
  spaceId: string;
  startedAt: number;
  ranMs: number;
  agentPid: number;
  shellPid?: number;
  heavyPid?: number;
  done: boolean;
  killed: boolean;
}

/** A recorded reading to replay: time since the start, and the shares at that moment. */
export interface ReplayPoint {
  at: number;
  free: number;
  swap?: number;
  pressure?: number;
}

export interface SimulationOptions {
  /** Memory of the simulated Mac. */
  totalBytes: number;
  /** Share used by everything that isn't Strukt (other apps, the system). */
  otherShare: number;
  /** Replay these readings instead of the memory model (the incident tests). */
  replay?: readonly ReplayPoint[];
  /** Extra memory used by other apps over time, on top of `otherShare` (a spike). */
  otherSpike?: (atMs: number) => number;
}

/**
 * A simulated Mac for the governor: a process table, a memory model where each space's test
 * run ramps up to its peak and stops growing while frozen, and a queue of jobs. The governor
 * acts on it through the same deps it uses on a real Mac.
 */
export class Simulation {
  readonly procs = new FakeProcesses();
  readonly spaces: { id: string; projectId: string; title: string; status: string }[] = [];
  readonly runs: SimRun[] = [];
  private readonly queue: SimJob[] = [];
  private nextSpace = 1;
  /** Lowest free share seen, and how long free memory stayed in an emergency. */
  lowestFree = 1;
  emergencyMs = 0;
  peakRunning = 0;
  now = 0;

  constructor(private readonly options: SimulationOptions) {
    this.procs.add({ pid: SELF, ppid: 1, name: 'node', footprint: 150 * MB });
  }

  /** The reading a real Mac would give now. */
  memory(): { total: number; free: number; swap: number; pressure: number } {
    const total = this.options.totalBytes;
    const replay = this.options.replay;
    if (replay?.length) {
      const point = [...replay].reverse().find((p) => p.at <= this.now) ?? replay[0]!;
      return { total, free: point.free, swap: point.swap ?? 0, pressure: point.pressure ?? 1 };
    }
    const ours = [...this.procs.procs.values()].reduce((n, p) => n + p.footprint, 0);
    const other = this.options.otherShare + (this.options.otherSpike?.(this.now) ?? 0);
    const free = Math.max(0, 1 - other - ours / total);
    const pressure = free < 0.1 ? 4 : free < 0.2 ? 2 : 1;
    const swap = Math.min(1, Math.max(0, (0.15 - free) * 4));
    return { total, free, swap, pressure };
  }

  enqueue(job: SimJob): void {
    if (job.manual) this.start(job);
    else this.queue.push(job);
  }

  /** What the governor's `startQueued` does here: start the first job when admitted. */
  startQueued(
    admit: (item: {
      projectId: string;
    }) => { admit: true } | { admit: false; reason: string; projectFull?: boolean },
  ) {
    const next = this.queue[0];
    if (!next) return {};
    const answer = admit({ projectId: next.projectId });
    if (!answer.admit) return { heldBy: answer.reason };
    this.queue.shift();
    const run = this.start(next);
    return { started: { itemId: `que_${run.spaceId}`, spaceId: run.spaceId, title: next.title } };
  }

  private start(job: SimJob): SimRun {
    const spaceId = `spc_sim${this.nextSpace++}`;
    this.spaces.push({ id: spaceId, projectId: job.projectId, title: job.title, status: 'setting_up' });
    const agent = this.procs.add({
      ppid: SELF,
      name: 'claude',
      env: { STRUKT_SPACE_ID: spaceId },
      footprint: 300 * MB,
      startMs: this.now,
    });
    const run: SimRun = {
      job,
      spaceId,
      startedAt: this.now,
      ranMs: 0,
      agentPid: agent.pid,
      done: false,
      killed: false,
    };
    this.runs.push(run);
    return run;
  }

  /** Moves every job forward by `ms`: setup, then the test run ramping up while not frozen. */
  advance(ms: number): void {
    this.now += ms;
    for (const run of this.runs) {
      if (run.done) continue;
      const space = this.spaces.find((s) => s.id === run.spaceId)!;
      const env = { STRUKT_SPACE_ID: run.spaceId };
      if (space.status === 'setting_up' && this.now - run.startedAt >= run.job.setupMs) {
        space.status = 'working';
        const cmd = `pnpm test ${run.job.title}`;
        const shell = this.procs.add({
          ppid: run.agentPid,
          name: 'zsh',
          env,
          footprint: 4 * MB,
          args: ['/bin/zsh', '-c', `eval '${cmd}'`],
          startMs: this.now,
        });
        const heavy = this.procs.add({
          ppid: shell.pid,
          name: 'node',
          env,
          footprint: 50 * MB,
          args: cmd.split(' '),
          startMs: this.now,
        });
        run.shellPid = shell.pid;
        run.heavyPid = heavy.pid;
        continue;
      }
      if (space.status !== 'working' || run.heavyPid === undefined) continue;
      const heavy = this.procs.procs.get(run.heavyPid);
      if (!heavy) {
        // Killed to save the Mac: the agent sees the failure and waits for you.
        run.killed = true;
        run.done = true;
        space.status = 'waiting';
        continue;
      }
      if (heavy.stopped) continue;
      run.ranMs += ms;
      heavy.cpuNs += ms * 1e6;
      heavy.footprint = Math.max(50 * MB, Math.min(1, run.ranMs / run.job.rampMs) * run.job.peakBytes);
      if (run.ranMs >= run.job.workMs) {
        this.procs.remove(run.heavyPid);
        if (run.shellPid) this.procs.remove(run.shellPid);
        this.procs.remove(run.agentPid);
        run.done = true;
        space.status = 'in_review';
      }
    }
    const m = this.memory();
    this.lowestFree = Math.min(this.lowestFree, m.free);
    if (m.free < 0.08) this.emergencyMs += ms;
    this.peakRunning = Math.max(
      this.peakRunning,
      this.spaces.filter((s) => s.status === 'working' || s.status === 'setting_up').length,
    );
  }

  /** Every job queued or started has finished (or was stopped). */
  get finished(): boolean {
    return this.queue.length === 0 && this.runs.every((r) => r.done);
  }
}
