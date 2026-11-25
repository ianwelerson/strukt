import { watchClock, type ClockGap, type Interrupts } from '@strukt/shared';

/**
 * Sleep and wake for the engine (F-006). The app says when the Mac goes to sleep and wakes
 * (Electron's power events); with no window open, a jump of the wall clock between engine ticks
 * says it after the fact. Either way calls in flight stop at once (they'd fail minutes later
 * otherwise), the diagnostics recorder marks the span so its timings leave it out, and the
 * connection is checked again before calls try once more.
 */
export interface SleepWatchDeps {
  interrupts: Interrupts;
  /** Checks the connection now; true when online (or when nothing checks it). */
  checkOnline: () => Promise<boolean>;
  /** The span the Mac slept, for the diagnostics recorder and the event log. */
  onSleep: (span: { from: number; to: number }) => void;
  now?: () => number;
  /** Ticks of the clock watch; tests pass their own. */
  tickMs?: number;
  gapMs?: number;
  /** Starts the timer (default true; tests drive `clockGap` themselves). */
  watch?: boolean;
}

export interface SleepWatch {
  /** The app's power events. */
  power(state: 'suspend' | 'resume', at?: number): void;
  /** A clock jump the watch found (the timer calls it; tests call it directly). */
  clockGap(gap: ClockGap): void;
  /** Whether the Mac is asleep as far as the app said (suspend without resume yet). */
  asleep(): boolean;
  stop(): void;
}

export function startSleepWatch(deps: SleepWatchDeps): SleepWatch {
  const now = deps.now ?? Date.now;
  let suspendedAt: number | null = null;
  /** The end of the last sleep already noted, so the clock watch doesn't count it twice. */
  let lastWake = 0;

  function woke(from: number, to: number) {
    lastWake = to;
    deps.onSleep({ from, to });
    // Calls that started before the sleep are cut now; new ones wait until the check is back.
    deps.interrupts.interrupt('sleep', to);
    void deps
      .checkOnline()
      .catch(() => false)
      .then((online) => {
        if (online) deps.interrupts.back(now());
      });
  }

  const watch =
    deps.watch === false
      ? null
      : watchClock({
          onGap: (gap) => api.clockGap(gap),
          ...(deps.tickMs ? { tickMs: deps.tickMs } : {}),
          ...(deps.gapMs ? { gapMs: deps.gapMs } : {}),
          now,
        });

  const api: SleepWatch = {
    power(state, at = now()) {
      if (state === 'suspend') {
        if (suspendedAt !== null) return;
        suspendedAt = at;
        // Calls in flight would only fail after the wake: stop them before the sleep.
        deps.interrupts.interrupt('sleep', at);
        return;
      }
      const from = suspendedAt ?? at;
      suspendedAt = null;
      woke(from, at);
    },
    clockGap(gap) {
      // The app already said so (its resume came first), or this jump is inside a known sleep.
      if (suspendedAt !== null || gap.from < lastWake) return;
      woke(gap.from, gap.to);
    },
    asleep: () => suspendedAt !== null,
    stop: () => watch?.stop(),
  };
  return api;
}
