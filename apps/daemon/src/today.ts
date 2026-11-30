/**
 * Today in the engine (ADR 0076): the one scheduler that sleeps until the next thing due and
 * re-arms after every change. It alerts before meetings, records held starts, syncs calendars
 * and the people inbox, offers the brief and End the day, and tidies up at midnight. Off, it
 * holds no timer at all.
 *
 * Alerts and offers already made are read back from the event log, so a restart never alerts
 * twice. The event carries the occurrence key, never the meeting's title.
 */
import {
  alertKey,
  createTodayScheduler,
  dayRange,
  localDate,
  meetingRef,
  type Due,
  type TodayScheduler,
} from '@strukt/core';
import type { Core } from '@strukt/core';
import type { Logger } from '@strukt/shared';

export interface TodayEngine {
  scheduler: TodayScheduler;
  /** Something changed (an approval, a sync, a setting): re-arm. */
  changed(): void;
  stop(): void;
  /** For the soak: timers held (0 or 1). */
  timers(): number;
}

/** The words of a meeting alert. The title stays out: the event log keeps what notifications say. */
export function meetingAlert(minutes: number, links: number): { title: string; body: string } {
  return {
    title: minutes <= 0 ? 'A meeting starts now' : `A meeting starts in ${minutes} min`,
    body:
      links === 0
        ? 'Open Strukt to see it and join.'
        : `${links === 1 ? '1 linked item' : `${links} linked items`}. Open Strukt to prepare and join.`,
  };
}

export function startToday(core: Core, log: Logger): TodayEngine {
  const seen = (type: string) => ({
    has: (key: string) => core.events.list({ types: [type], subjectId: key, limit: 1 }).length > 0,
    add: (key: string) => void core.events.append({ type, subjectType: 'today', subjectId: key }),
  });
  const clock = core.todayClock;

  async function run(due: Due) {
    const s = core.today.settings();
    switch (due.kind) {
      case 'alert': {
        const e = core.today.events().find((x) => x.uid === due.ref) ?? core.calendar.event(due.ref ?? '');
        if (!e) return;
        const links = core.today.view().brief.meetings.find((m) => m.uid === e.uid)?.links.length ?? 0;
        const minutes = Math.max(0, Math.round((e.start - clock.now()) / 60_000));
        await core.notifier.send({ ...meetingAlert(minutes, links), route: `meeting/${meetingRef(e.uid)}` });
        // `meeting.alerted` (subject: the occurrence) was recorded by the scheduler's `alerted`.
        return;
      }
      case 'start':
        core.today.checkHeld();
        return;
      case 'brief':
        core.today.brief(true);
        return;
      case 'end_day':
        core.events.append({ type: 'today.end_day_offered', data: {} });
        return;
      case 'sync':
        await core.calendar.sync();
        await core.people.sync().catch(() => undefined);
        return;
      case 'midnight':
        core.today.prune();
        return;
      default:
        void s;
    }
  }

  const scheduler = createTodayScheduler({
    clock,
    enabled: () => core.settings.get()['features.today'],
    events: () => {
      const date = localDate(clock.now(), clock.zone());
      const r = dayRange(date, clock.zone());
      return core.calendar.events({ from: r.from, to: r.to + 86_400_000 });
    },
    alertMinutes: () => core.today.settings().meetingAlertMinutes,
    briefAt: () => core.today.settings().briefAt,
    endDayAt: () => core.today.settings().endDayAt,
    nextSyncAt: () => core.calendar.nextSyncAt(),
    starts: () => {
      const p = core.today.plan();
      if (!p || p.status !== 'approved') return [];
      return p.entries
        .filter((e) => e.kind === 'start' && e.at > clock.now() - 60_000)
        .map((e) => ({ ref: e.ref, at: e.at }));
    },
    alerted: seen('meeting.alerted'),
    offered: seen('today.offered'),
    run: (due) => run(due).catch((err: unknown) => log.warn({ err, kind: due.kind }, 'a Today step failed')),
  });

  // Settings that change what is due re-arm it; turning Today off stops its timer.
  const off = core.events.subscribe((e) => {
    if (
      e.type === 'settings.changed' ||
      e.type === 'settings.unset' ||
      e.type === 'calendar.synced' ||
      e.type === 'today.plan_approved'
    )
      setImmediate(() => scheduler.poke());
  });
  scheduler.poke();
  return {
    scheduler,
    changed: () => scheduler.poke(),
    stop() {
      off();
      scheduler.stop();
      core.focus.dispose();
    },
    timers: () => scheduler.timers(),
  };
}

export { alertKey };
