/**
 * Connectivity (D16.1). The daemon runs a probe (an HTTPS request with a known answer) on a fixed
 * period. Going offline is cheap to undo, so a single failure is enough; coming back needs
 * `ONLINE_AFTER` passes in a row, the second one sooner, so an unstable link settles instead of
 * switching every period. A Wi-Fi sign-in page returns the wrong answer and so reads as offline.
 *
 * Provider calls report how they went: a call that got through counts as online (even when the
 * check's own address is blocked), a call that couldn't reach its host asks for a check now, and
 * calls that keep timing out feed the low-bandwidth suggestion.
 */
import type { Database } from '@strukt/db';

/** Resolves true when the secure request got the expected answer. Never rejects on purpose. */
export type Probe = () => Promise<boolean>;

export const CHECK_EVERY_MS = 30_000;
/** Passing checks in a row that end an offline spell. */
export const ONLINE_AFTER = 2;
/** After the first good answer while offline, the second check comes this soon. */
export const CONFIRM_AFTER_MS = 5_000;
/** A call that couldn't reach its host asks for a check, at most this often. */
const SOON_MIN_MS = 5_000;
/** A failed check doesn't count while a provider call got through this recently. */
export const CALL_TRUST_MS = 2 * CHECK_EVERY_MS;
/** Timeouts in this window count toward the low-bandwidth suggestion. */
export const TIMEOUT_WINDOW_MS = 10 * 60_000;

export interface ConnectivityStatus {
  online: boolean;
  /** When it went online or offline last (when Strukt started, if it never changed). */
  since: number;
  checkedAt: number | null;
  /** The last good answer or successful call. */
  lastOkAt: number | null;
  /** Calls that timed out in the last 10 minutes. */
  timeouts: number;
  /** Whether connectivity is checked at all (a probe was given). */
  watching: boolean;
}

export interface ConnectivityOptions {
  database: Database;
  /** The secure request. Without one, Strukt never checks and counts as online (tests, CLI). */
  probe?: Probe;
  now?: () => number;
}

export type ConnectivityListener = (online: boolean, offlineForMs: number) => void;

export function createConnectivity(options: ConnectivityOptions) {
  const now = options.now ?? Date.now;
  const { events } = options.database;
  let online = true;
  let since = now();
  let checkedAt: number | null = null;
  let lastOkAt: number | null = null;
  let lastCallOkAt: number | null = null;
  let good = 0;
  let soon = false;
  let lastSoonAt = Number.NEGATIVE_INFINITY;
  let checking: Promise<ConnectivityStatus> | null = null;
  let probe = options.probe;
  const timeouts: number[] = [];
  const listeners = new Set<ConnectivityListener>();

  function recentTimeouts(at: number): number {
    while (timeouts.length && at - timeouts[0]! > TIMEOUT_WINDOW_MS) timeouts.shift();
    return timeouts.length;
  }

  function status(): ConnectivityStatus {
    return {
      online,
      since,
      checkedAt,
      lastOkAt,
      timeouts: recentTimeouts(now()),
      watching: Boolean(probe),
    };
  }

  function change(to: boolean, at: number) {
    const was = since;
    online = to;
    since = at;
    good = 0;
    events.append({
      type: to ? 'travel.online' : 'travel.offline',
      data: to ? { offlineForMs: at - was } : {},
    });
    for (const fn of listeners) fn(to, to ? at - was : 0);
  }

  async function runCheck(): Promise<ConnectivityStatus> {
    if (!probe) return status();
    const ok = await probe().catch(() => false);
    const at = now();
    checkedAt = at;
    soon = false;
    if (ok) {
      lastOkAt = at;
      if (!online && ++good >= ONLINE_AFTER) change(true, at);
    } else {
      good = 0;
      // A provider call got through a moment ago: the check's address is blocked (a firewall, a
      // network that drops it), not the connection. Stay online.
      if (online && !(lastCallOkAt !== null && at - lastCallOkAt < CALL_TRUST_MS)) change(false, at);
    }
    return status();
  }

  return {
    status,
    online: () => online,
    offline: () => !online,
    /** A call just failed to reach its host and the check that settles it hasn't run yet. */
    suspect: () => Boolean(probe) && online && soon,

    /** Whether the engine should check now: every 30 s, sooner to confirm a return or a failure. */
    due(at: number): boolean {
      if (!probe || checking) return false;
      if (checkedAt === null) return true;
      if (soon) return true;
      if (!online && good > 0) return at - checkedAt >= CONFIRM_AFTER_MS;
      return at - checkedAt >= CHECK_EVERY_MS;
    },

    /** Runs the secure request now (the engine step, or your Check again). */
    check(): Promise<ConnectivityStatus> {
      checking ??= runCheck().finally(() => {
        checking = null;
      });
      return checking;
    },

    /** How a provider call went. */
    report(outcome: 'ok' | 'timeout' | 'unreachable'): void {
      const at = now();
      if (outcome === 'ok') {
        // A call that reached its host is the best evidence of being online there is.
        lastOkAt = at;
        lastCallOkAt = at;
        soon = false;
        if (!online) change(true, at);
        return;
      }
      if (outcome === 'timeout') {
        timeouts.push(at);
        recentTimeouts(at);
      }
      if (online && at - lastSoonAt >= SOON_MIN_MS) {
        soon = true;
        lastSoonAt = at;
      }
    },

    /** Called on every change: online again (with how long it was offline) or offline. */
    onChange(fn: ConnectivityListener): () => void {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },

    /** The daemon sets the secure request once it starts. */
    setProbe(next: Probe | undefined): void {
      probe = next;
      if (!next && !online) change(true, now());
    },
  };
}
export type Connectivity = ReturnType<typeof createConnectivity>;
