import { StruktError, type Logger } from '@strukt/shared';

/**
 * Background housekeeping that runs in the daemon, not in a window: PR states, tracker items,
 * stray processes, disk, updates… Each job runs on its own interval.
 */
export interface HousekeepingJob {
  readonly name: string;
  readonly intervalMs: number;
  /** Slow down while you are away (default true). Message delivery, for one, never slows. */
  readonly slowWhenAway?: boolean;
  /**
   * It reaches the internet (D16.1): skipped while offline, run at once when the connection is
   * back (the catch-up refresh).
   */
  readonly network?: boolean;
  /**
   * In low-bandwidth mode (D16.2): this interval instead, or `off` (trackers). Your Refresh still
   * runs it.
   */
  readonly lowBandwidth?: number | 'off';
  run(): void | Promise<void>;
}

/** Whether jobs may use the network now. */
export interface HousekeepingNetwork {
  offline: boolean;
  lowBandwidth: boolean;
}

export interface JobStatus {
  name: string;
  intervalMs: number;
  /** The interval in effect right now (slowed while you are away). */
  effectiveMs: number;
  lastRunAt: number | null;
  /** When it last finished without an error: how old its data is. */
  lastOkAt: number | null;
  nextRunAt: number;
  running: boolean;
  /** Why it doesn't run now: offline, or off in low-bandwidth mode. */
  paused: 'offline' | 'low_bandwidth' | null;
  network: boolean;
  failures: number;
  lastError: string | null;
}

export interface HousekeepingOptions {
  jobs: readonly HousekeepingJob[];
  log: Logger;
  /** You count as away after this long without activity (default 15 min). */
  awayAfterMs?: number;
  /** Intervals are multiplied by this while you are away (default 4). */
  slowdown?: number;
  /** When activity was last seen (default: now). */
  now?: number;
  /** Offline and low-bandwidth, as Travel mode says. Default: online, normal. */
  network?: () => HousekeepingNetwork;
  /** A job finished after `ms`, well or not (the diagnostics recorder times them). */
  onRun?: (name: string, ms: number, ok: boolean) => void;
}

export interface Housekeeping {
  /** Starts every job that is due. Called by the engine on each tick. */
  tick(now: number): void;
  /** You did something in a window: back to full speed. */
  markActive(now: number): void;
  isAway(now: number): boolean;
  /**
   * Your Refresh: runs the job (or every job) now, whatever its interval. Never slowed.
   * Resolves when the runs finish.
   */
  refresh(name?: string, now?: number): Promise<void>;
  /**
   * The catch-up refresh: runs every job that uses the network now (back online, or out of
   * low-bandwidth mode). Resolves when they finish.
   */
  catchUp(now?: number): Promise<void>;
  status(now: number): JobStatus[];
}

interface JobState {
  job: HousekeepingJob;
  lastRunAt: number | null;
  lastOkAt: number | null;
  running: Promise<void> | null;
  failures: number;
  lastError: string | null;
}

export function createHousekeeping(options: HousekeepingOptions): Housekeeping {
  const awayAfterMs = options.awayAfterMs ?? 20 * 60_000;
  const slowdown = options.slowdown ?? 4;
  const { log } = options;
  const network = options.network ?? (() => ({ offline: false, lowBandwidth: false }));
  let lastActiveAt = options.now ?? Date.now();
  const states = new Map<string, JobState>(
    options.jobs.map((job) => [
      job.name,
      { job, lastRunAt: null, lastOkAt: null, running: null, failures: 0, lastError: null },
    ]),
  );

  const isAway = (now: number) => now - lastActiveAt >= awayAfterMs;
  const pausedOf = (state: JobState, net: HousekeepingNetwork): JobStatus['paused'] => {
    if (!state.job.network) return null;
    if (net.offline) return 'offline';
    if (net.lowBandwidth && state.job.lowBandwidth === 'off') return 'low_bandwidth';
    return null;
  };
  const effective = (state: JobState, now: number) => {
    const low = network().lowBandwidth && state.job.network ? state.job.lowBandwidth : undefined;
    const base = typeof low === 'number' ? Math.max(low, state.job.intervalMs) : state.job.intervalMs;
    return base * (isAway(now) && state.job.slowWhenAway !== false ? slowdown : 1);
  };
  const nextRunAt = (state: JobState, now: number) =>
    state.lastRunAt === null ? now : state.lastRunAt + effective(state, now);

  function run(state: JobState, now: number): Promise<void> {
    if (state.running) return state.running;
    state.lastRunAt = now;
    const started = performance.now();
    const timed = (ok: boolean) => options.onRun?.(state.job.name, performance.now() - started, ok);
    state.running = (async () => state.job.run())()
      .then(
        () => {
          state.lastError = null;
          state.lastOkAt = Date.now();
          timed(true);
        },
        (error: unknown) => {
          timed(false);
          state.failures++;
          state.lastError = error instanceof Error ? error.message : String(error);
          log.error({ err: error, job: state.job.name }, 'housekeeping job failed');
        },
      )
      .finally(() => {
        state.running = null;
      });
    return state.running;
  }

  return {
    tick(now) {
      const net = network();
      for (const state of states.values()) {
        if (pausedOf(state, net)) continue;
        if (!state.running && now >= nextRunAt(state, now)) void run(state, now);
      }
    },
    markActive(now) {
      lastActiveAt = Math.max(lastActiveAt, now);
    },
    isAway,
    async refresh(name, now = Date.now()) {
      const targets = name ? [states.get(name)] : [...states.values()];
      if (targets.some((s) => !s)) throw new Error(`No housekeeping job named ${name}.`);
      // Offline, what needs the network waits; asked for by name, you hear why.
      const offline = network().offline;
      if (offline && name && targets[0]!.job.network)
        throw new StruktError(
          'UNAVAILABLE',
          "You're offline. It refreshes by itself when the connection is back.",
          { details: { offline: true } },
        );
      await Promise.all(targets.filter((s) => !(offline && s!.job.network)).map((s) => run(s!, now)));
    },
    async catchUp(now = Date.now()) {
      if (network().offline) return;
      const due = [...states.values()].filter((s) => s.job.network && !pausedOf(s, network()));
      await Promise.all(due.map((s) => run(s, now)));
    },
    status(now) {
      const net = network();
      return [...states.values()].map((s) => ({
        name: s.job.name,
        intervalMs: s.job.intervalMs,
        effectiveMs: effective(s, now),
        lastRunAt: s.lastRunAt,
        lastOkAt: s.lastOkAt,
        nextRunAt: nextRunAt(s, now),
        running: s.running !== null,
        paused: pausedOf(s, net),
        network: s.job.network === true,
        failures: s.failures,
        lastError: s.lastError,
      }));
    },
  };
}
