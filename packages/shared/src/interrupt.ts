import { AsyncLocalStorage } from 'node:async_hooks';
import { StruktError } from './errors';

/**
 * Calls that reach the network end on time, and end at once when the Mac sleeps or the
 * connection drops, instead of hanging until the connection comes back (F-006).
 *
 * - `deadline` runs one call with a timeout and the signals that may stop it.
 * - An `Interrupts` hub aborts every call in flight when the Mac sleeps or goes offline, and
 *   says when it is back, so a call can try once more.
 * - `withCallSignal` hands a signal down through code that doesn't pass one (a chat's tool runs
 *   a procedure that calls an MCP server): `callSignal()` reads it where the call is made.
 */

/** Why calls in flight were stopped: the Mac slept, or the connection dropped. */
export type InterruptReason = 'sleep' | 'offline';

/** A call stopped because the Mac slept or went offline. Worth one more try once back. */
export class CallInterruptedError extends StruktError {
  constructor(readonly reason: InterruptReason) {
    super(
      'UNAVAILABLE',
      reason === 'sleep'
        ? 'The Mac went to sleep during the call.'
        : 'The connection dropped during the call.',
      { details: { interrupted: reason } },
    );
  }
}

/** A call that took longer than its caller allows. */
export class CallTimeoutError extends StruktError {
  constructor(
    readonly ms: number,
    message = `No answer in ${Math.round(ms / 1000)} s.`,
  ) {
    super('UNAVAILABLE', message, { details: { timeout: true, ms } });
  }
}

/** A call you stopped (Stop in a chat). */
export class CallStoppedError extends StruktError {
  constructor(message = 'Stopped.') {
    super('UNAVAILABLE', message, { details: { stopped: true } });
  }
}

export const isInterrupted = (error: unknown): error is CallInterruptedError =>
  error instanceof CallInterruptedError;
export const isCallTimeout = (error: unknown): error is CallTimeoutError => error instanceof CallTimeoutError;
export const isCallStopped = (error: unknown): error is CallStoppedError => error instanceof CallStoppedError;

/** The reason a signal was aborted with, as an error (an abort without one reads as a stop). */
export function abortError(signal: AbortSignal): Error {
  const reason: unknown = signal.reason;
  if (reason instanceof Error && reason.name !== 'AbortError') return reason;
  return new CallStoppedError();
}

export interface DeadlineOptions {
  /** Stop waiting after this long. */
  timeoutMs: number;
  /** Any of these aborting stops the call at once (missing ones are skipped). */
  signals?: readonly (AbortSignal | null | undefined)[];
  /** The timeout's words ("Mail didn't answer in 30 s."). */
  timeoutMessage?: string;
}

/**
 * Runs `run` with a signal that aborts on the timeout or when any given signal aborts, and
 * settles at once when that happens, whether or not `run` honors the signal. The error is the
 * abort's reason: `CallTimeoutError`, `CallInterruptedError` or `CallStoppedError`.
 */
export async function deadline<T>(
  run: (signal: AbortSignal) => Promise<T>,
  options: DeadlineOptions,
): Promise<T> {
  const controller = new AbortController();
  const signals = (options.signals ?? []).filter((s): s is AbortSignal => Boolean(s));
  const already = signals.find((s) => s.aborted);
  if (already) throw abortError(already);
  const onAbort = (s: AbortSignal) => () => controller.abort(abortError(s));
  const listeners = signals.map((s) => {
    const fn = onAbort(s);
    s.addEventListener('abort', fn, { once: true });
    return [s, fn] as const;
  });
  const timer = setTimeout(
    () => controller.abort(new CallTimeoutError(options.timeoutMs, options.timeoutMessage)),
    options.timeoutMs,
  );
  timer.unref?.();
  let stop: (() => void) | undefined;
  const stopped = new Promise<never>((_, reject) => {
    stop = () => reject(abortError(controller.signal));
    controller.signal.addEventListener('abort', stop, { once: true });
  });
  // The race's loser must never surface as an unhandled rejection.
  stopped.catch(() => {});
  try {
    return await Promise.race([run(controller.signal), stopped]);
  } finally {
    clearTimeout(timer);
    if (stop) controller.signal.removeEventListener('abort', stop);
    for (const [s, fn] of listeners) s.removeEventListener('abort', fn);
  }
}

/** Waits for `promise`, or rejects at once with the signal's reason when it aborts. */
export function abortable<T>(promise: Promise<T>, signal: AbortSignal | null | undefined): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) {
    promise.catch(() => {});
    return Promise.reject(abortError(signal));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      promise.catch(() => {});
      reject(abortError(signal));
    };
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (v) => {
        signal.removeEventListener('abort', onAbort);
        resolve(v);
      },
      (e: unknown) => {
        signal.removeEventListener('abort', onAbort);
        reject(e as Error);
      },
    );
  });
}

const scope = new AsyncLocalStorage<AbortSignal>();

/** Runs `fn` with `signal` as the call signal of everything it starts (see `callSignal`). */
export function withCallSignal<T>(signal: AbortSignal | null | undefined, fn: () => T): T {
  if (!signal) return fn();
  const outer = scope.getStore();
  return scope.run(outer ? AbortSignal.any([outer, signal]) : signal, fn);
}

/** The signal of the work this call is part of (a chat turn you can stop), if any. */
export const callSignal = (): AbortSignal | undefined => scope.getStore();

export type InterruptListener = (reason: InterruptReason, at: number) => void;

export interface Interrupts {
  /** A signal that aborts at the next sleep or connection drop. A new one after each. */
  signal(): AbortSignal;
  /** The Mac slept or the connection dropped: every call holding `signal()` stops now. */
  interrupt(reason: InterruptReason, at?: number): void;
  /** Awake and online again. */
  back(at?: number): void;
  /** Whether an interruption is still waiting for `back`. */
  down(): boolean;
  /**
   * Resolves true once back (at once when nothing is down), false after `timeoutMs` or when
   * the signal aborts. A call that was interrupted tries once more only after this.
   */
  whenBack(timeoutMs: number, signal?: AbortSignal): Promise<boolean>;
  onInterrupt(fn: InterruptListener): () => void;
  onBack(fn: (at: number) => void): () => void;
}

/** The hub the engine feeds from sleep, wake and connectivity, and calls hold a signal of. */
export function createInterrupts(options: { now?: () => number } = {}): Interrupts {
  const now = options.now ?? Date.now;
  let controller = new AbortController();
  let isDown = false;
  const waiters = new Set<(ok: boolean) => void>();
  const interruptListeners = new Set<InterruptListener>();
  const backListeners = new Set<(at: number) => void>();
  return {
    signal: () => controller.signal,
    interrupt(reason, at = now()) {
      isDown = true;
      const old = controller;
      controller = new AbortController();
      old.abort(new CallInterruptedError(reason));
      for (const fn of interruptListeners) fn(reason, at);
    },
    back(at = now()) {
      if (!isDown) return;
      isDown = false;
      for (const w of [...waiters]) w(true);
      for (const fn of backListeners) fn(at);
    },
    down: () => isDown,
    whenBack(timeoutMs, signal) {
      if (!isDown) return Promise.resolve(true);
      return new Promise<boolean>((resolve) => {
        const done = (ok: boolean) => {
          waiters.delete(done);
          clearTimeout(timer);
          signal?.removeEventListener('abort', onAbort);
          resolve(ok);
        };
        const onAbort = () => done(false);
        const timer = setTimeout(() => done(false), timeoutMs);
        timer.unref?.();
        signal?.addEventListener('abort', onAbort, { once: true });
        waiters.add(done);
      });
    },
    onInterrupt(fn) {
      interruptListeners.add(fn);
      return () => interruptListeners.delete(fn);
    },
    onBack(fn) {
      backListeners.add(fn);
      return () => backListeners.delete(fn);
    },
  };
}

/** A clock gap as the clock watch sees it: the wall clock moved this far past the tick. */
export interface ClockGap {
  /** When the last tick ran, and when this one did (wall clock). */
  from: number;
  to: number;
  /** How far past the expected tick the wall clock moved. */
  gapMs: number;
}

/** A gap this long between ticks means the Mac slept (or the engine was stopped). */
export const CLOCK_GAP_MS = 20_000;
export const CLOCK_TICK_MS = 5_000;

/**
 * Spots a sleep from inside the process: the wall clock jumps past a tick that should have come
 * `tickMs` after the last. Node's timers don't count time asleep on macOS, so a call's own
 * timeout can't see it.
 */
export function watchClock(options: {
  onGap: (gap: ClockGap) => void;
  tickMs?: number;
  gapMs?: number;
  now?: () => number;
}): { check(at?: number): ClockGap | null; stop(): void } {
  const tickMs = options.tickMs ?? CLOCK_TICK_MS;
  const gapMs = options.gapMs ?? CLOCK_GAP_MS;
  const now = options.now ?? Date.now;
  let last = now();
  const check = (at = now()): ClockGap | null => {
    const gap = at - last - tickMs;
    const from = last;
    last = at;
    if (gap < gapMs) return null;
    const found = { from, to: at, gapMs: gap };
    options.onGap(found);
    return found;
  };
  const timer = setInterval(() => check(), tickMs);
  timer.unref?.();
  return { check, stop: () => clearInterval(timer) };
}
