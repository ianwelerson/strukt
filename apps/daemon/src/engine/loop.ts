import type { Logger } from '@strukt/shared';

export interface TickContext {
  /** Tick start time (ms). */
  readonly now: number;
  /** 1, 2, 3 … */
  readonly tick: number;
}

/**
 * One piece of engine work. Steps run in order on every tick, each isolated: a step that
 * throws, rejects or hangs is logged and never stops the loop or the steps after it.
 */
export interface EngineStep {
  readonly name: string;
  /** Run at most this often (e.g. connectivity every 30 s). Default: every tick. */
  readonly everyMs?: number;
  run(ctx: TickContext): void | Promise<void>;
}

export interface StepStats {
  runs: number;
  failures: number;
  timeouts: number;
  /** Still running from an earlier tick (it hung past the step timeout). */
  running: boolean;
  lastRunAt: number | null;
  lastError: string | null;
}

export interface EngineOptions {
  steps: readonly EngineStep[];
  log: Logger;
  /** Default 1000. */
  tickMs?: number;
  /** A step running longer than this is left to finish on its own and skipped until it does. */
  stepTimeoutMs?: number;
}

export interface Engine {
  start(): void;
  /** Stops scheduling ticks and waits for the current one to finish. */
  stop(): Promise<void>;
  /** Runs a tick now (between scheduled ones), e.g. after a stop request. */
  nudge(): void;
  /** Runs exactly one tick (tests, and `nudge`). */
  tickOnce(): Promise<void>;
  stats(): { ticks: number; lastTickAt: number | null; steps: Record<string, StepStats> };
}

const TIMED_OUT = Symbol('timed out');

/**
 * The engine loop: a tick every `tickMs` (1 s), steps in order. The next tick is scheduled
 * after the current one ends, so ticks never overlap.
 */
export function createEngine(options: EngineOptions): Engine {
  const tickMs = options.tickMs ?? 1000;
  const stepTimeoutMs = options.stepTimeoutMs ?? 10_000;
  const { log } = options;
  const stats = new Map<string, StepStats>(
    options.steps.map((s) => [
      s.name,
      { runs: 0, failures: 0, timeouts: 0, running: false, lastRunAt: null, lastError: null },
    ]),
  );
  let ticks = 0;
  let lastTickAt: number | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let running = false;
  let current: Promise<void> | null = null;
  let nudged = false;

  async function runStep(step: EngineStep, ctx: TickContext): Promise<void> {
    const s = stats.get(step.name)!;
    if (s.running) return;
    if (step.everyMs !== undefined && s.lastRunAt !== null && ctx.now - s.lastRunAt < step.everyMs) return;
    s.running = true;
    s.lastRunAt = ctx.now;
    s.runs++;
    const work = (async () => step.run(ctx))().then(
      () => {
        s.lastError = null;
      },
      (error: unknown) => {
        s.failures++;
        s.lastError = error instanceof Error ? error.message : String(error);
        log.error({ err: error, step: step.name }, 'engine step failed');
      },
    );
    const settled = work.finally(() => {
      s.running = false;
    });
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const result = await Promise.race([
      settled,
      new Promise<typeof TIMED_OUT>((resolve) => {
        timeout = setTimeout(() => resolve(TIMED_OUT), stepTimeoutMs);
      }),
    ]);
    clearTimeout(timeout);
    if (result === TIMED_OUT) {
      s.timeouts++;
      log.warn({ step: step.name, ms: stepTimeoutMs }, 'engine step is slow; skipping it until it finishes');
    }
  }

  async function tickOnce(): Promise<void> {
    if (current) return current;
    current = (async () => {
      const ctx: TickContext = { now: Date.now(), tick: ++ticks };
      for (const step of options.steps) await runStep(step, ctx);
      lastTickAt = Date.now();
    })().finally(() => {
      current = null;
    });
    return current;
  }

  function schedule(delay: number): void {
    if (!running) return;
    timer = setTimeout(() => {
      timer = null;
      const started = Date.now();
      void tickOnce().then(() => {
        const again = nudged;
        nudged = false;
        schedule(again ? 0 : Math.max(0, tickMs - (Date.now() - started)));
      });
    }, delay);
  }

  return {
    start() {
      if (running) return;
      running = true;
      schedule(tickMs);
    },
    async stop() {
      running = false;
      if (timer) clearTimeout(timer);
      timer = null;
      await current;
    },
    nudge() {
      if (!running) return;
      if (current) {
        nudged = true;
        return;
      }
      if (timer) clearTimeout(timer);
      schedule(0);
    },
    tickOnce,
    stats() {
      return { ticks, lastTickAt, steps: Object.fromEntries([...stats].map(([k, v]) => [k, { ...v }])) };
    },
  };
}
