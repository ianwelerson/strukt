/**
 * One Today scheduler per host (ADR 0076). It holds at most one timer, sleeping until the next
 * thing due: a meeting alert, a scheduled start, the brief, End the day or a calendar sync. It
 * re-arms after every run and every change. Off, it holds none.
 */
import { isBusy, type CalendarEvent } from '@strukt/providers';
import { atLocal, localDate, type TodayClock } from './time';

export type DueKind = 'alert' | 'start' | 'brief' | 'end_day' | 'sync' | 'midnight';

export interface Due {
  kind: DueKind;
  at: number;
  /** For an alert: the meeting. For a start: the queue item id. */
  ref?: string;
}

export interface SchedulerDeps {
  clock: TodayClock;
  enabled: () => boolean;
  /** Today's and tomorrow's cached events. */
  events: () => readonly CalendarEvent[];
  alertMinutes: () => number;
  briefAt: () => string;
  /** Null on a host with no End the day. */
  endDayAt: () => string | null;
  nextSyncAt: () => number | null;
  /** Approved start times still ahead. */
  starts: () => readonly { ref: string; at: number }[];
  /** Alert keys already shown (uid and start), kept across restarts by the host. */
  alerted: { has(key: string): boolean; add(key: string): void };
  /** Days the brief and End the day were already offered, kept by the host. */
  offered: { has(key: string): boolean; add(key: string): void };
  run: (due: Due) => void | Promise<void>;
  /** The host's timers (tests pass fakes). */
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (t: unknown) => void;
}

/** An alert this late after the start still shows; later than that, it's skipped. */
export const ALERT_GRACE_MS = 60_000;
/** The longest the scheduler sleeps, so a moved clock or a missed change is caught. */
export const MAX_SLEEP_MS = 15 * 60_000;

export const alertKey = (e: Pick<CalendarEvent, 'uid' | 'start'>) => `${e.uid}@${e.start}`;

/** Meetings worth an alert: timed, busy, not declined or cancelled. */
export function alertable(events: readonly CalendarEvent[]): CalendarEvent[] {
  return events.filter((e) => !e.allDay && isBusy(e) && e.end > e.start);
}

export function createTodayScheduler(deps: SchedulerDeps) {
  const setTimer =
    deps.setTimer ??
    ((fn: () => void, ms: number) => {
      const t = setTimeout(fn, ms);
      (t as { unref?: () => void }).unref?.();
      return t;
    });
  const clearTimer = deps.clearTimer ?? ((t: unknown) => clearTimeout(t as ReturnType<typeof setTimeout>));
  let timer: unknown = null;
  let stopped = false;
  let running = false;

  /** Everything due now or later, soonest first. */
  function upcoming(): Due[] {
    const now = deps.clock.now();
    const zone = deps.clock.zone();
    const out: Due[] = [];
    const minutes = deps.alertMinutes();
    if (minutes > 0) {
      for (const e of alertable(deps.events())) {
        const key = alertKey(e);
        if (deps.alerted.has(key)) continue;
        // Already started (Strukt opened late, or the Mac slept through it): no alert.
        if (now > e.start + ALERT_GRACE_MS) continue;
        out.push({ kind: 'alert', at: e.start - minutes * 60_000, ref: e.uid });
      }
    }
    for (const s of deps.starts()) out.push({ kind: 'start', at: s.at, ref: s.ref });
    const date = localDate(now, zone);
    const briefAt = atLocal(date, deps.briefAt(), zone);
    if (!deps.offered.has(`brief:${date}`)) out.push({ kind: 'brief', at: briefAt });
    const end = deps.endDayAt();
    if (end && !deps.offered.has(`end:${date}`)) {
      const at = atLocal(date, end, zone);
      // Offered from its time until midnight.
      out.push({ kind: 'end_day', at });
    }
    const sync = deps.nextSyncAt();
    if (sync !== null) out.push({ kind: 'sync', at: sync });
    const tomorrow = atLocal(localDate(now + 86_400_000 + 3_600_000, zone), '00:00', zone);
    out.push({ kind: 'midnight', at: tomorrow > now ? tomorrow : now + 86_400_000 });
    return out.sort((a, b) => a.at - b.at);
  }

  async function tick() {
    timer = null;
    if (stopped || !deps.enabled()) return;
    if (running) return arm();
    running = true;
    try {
      const now = deps.clock.now();
      const zone = deps.clock.zone();
      const date = localDate(now, zone);
      for (const due of upcoming()) {
        if (due.at > now) break;
        if (due.kind === 'alert') {
          const e = deps.events().find((x) => x.uid === due.ref);
          if (!e) continue;
          deps.alerted.add(alertKey(e));
        } else if (due.kind === 'brief') deps.offered.add(`brief:${date}`);
        else if (due.kind === 'end_day') deps.offered.add(`end:${date}`);
        try {
          await deps.run(due);
        } catch {
          // One failed run never stops the others.
        }
      }
    } finally {
      running = false;
      arm();
    }
  }

  function arm() {
    if (timer !== null) {
      clearTimer(timer);
      timer = null;
    }
    if (stopped || !deps.enabled()) return;
    const now = deps.clock.now();
    const next = upcoming().find((d) => d.kind !== 'start' || d.at > now - 1) ?? null;
    const wait = next ? Math.max(0, Math.min(MAX_SLEEP_MS, next.at - now)) : MAX_SLEEP_MS;
    timer = setTimer(() => void tick(), wait);
  }

  return {
    /** Starts, or re-arms after a change (an approval, a sync, a setting). */
    poke: arm,
    /** Runs whatever is due now, then re-arms. */
    tick,
    stop() {
      stopped = true;
      if (timer !== null) clearTimer(timer);
      timer = null;
    },
    /** How many timers it holds: 0 or 1. A soak series. */
    timers: () => (timer === null ? 0 : 1),
    upcoming,
  };
}
export type TodayScheduler = ReturnType<typeof createTodayScheduler>;
