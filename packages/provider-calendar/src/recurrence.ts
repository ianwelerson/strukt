/**
 * Turns parsed events into occurrences inside the asked range only. Repeats step through wall
 * dates in the event's zone, so local times hold across daylight saving changes. Every loop is
 * bounded: periods walked, occurrences kept and occurrences in the range.
 */
import type { CalendarEvent, CalendarRange, CalendarResponse } from '@strukt/providers';
import type { IcsEvent, IcsRule, IcsTime } from './ics';
import { findJoinLink } from './joinLink';
import { addDays, daysInMonth, instantOf, weekday, type Wall } from './zone';

/** Occurrences kept in one range, across all events. */
export const MAX_OCCURRENCES = 1_000;
/** Periods (days, weeks, months, years) walked per series before giving up. */
const MAX_PERIODS = 50_000;
/** Steps for HOURLY and MINUTELY series. */
const MAX_STEPS = 200_000;

export interface ExpandOptions {
  sourceId: string;
  /** The zone floating times and all-day events are read in. */
  zone: string;
  /** Your own addresses, to find your response. Compared, never stored. */
  me?: readonly string[];
}

export interface ExpandResult {
  events: CalendarEvent[];
  notes: string[];
}

const instant = (t: IcsTime, zone: string) => instantOf(t.wall, t.zone ?? zone);

function responseOf(e: IcsEvent, me: readonly string[] | undefined): CalendarResponse {
  const mine = new Set((me ?? []).map((a) => a.toLowerCase()));
  if (e.organizer && mine.has(e.organizer)) return 'organizer';
  const a = e.attendees.find((x) => mine.has(x.address));
  if (!a) return e.attendees.length === 0 || !mine.size ? 'accepted' : 'needs_action';
  switch (a.partstat) {
    case 'ACCEPTED':
      return 'accepted';
    case 'TENTATIVE':
      return 'tentative';
    case 'DECLINED':
      return 'declined';
    default:
      return 'needs_action';
  }
}

function durationOf(e: IcsEvent, zone: string): number {
  if (e.end) {
    if (e.start.date && e.end.date) {
      const days = Math.round(
        (Date.UTC(e.end.wall.y, e.end.wall.m - 1, e.end.wall.d) -
          Date.UTC(e.start.wall.y, e.start.wall.m - 1, e.start.wall.d)) /
          86_400_000,
      );
      return Math.max(0, days) * 86_400_000;
    }
    return Math.max(0, instant(e.end, zone) - instant(e.start, zone));
  }
  if (e.durationMs !== undefined) return e.durationMs;
  return e.start.date ? 86_400_000 : 0;
}

/** The end of an occurrence that starts at a wall time. All-day ones end at a local midnight. */
function endOf(startWall: Wall, e: IcsEvent, zone: string, duration: number): number {
  if (e.start.date) {
    const days = Math.max(1, Math.round(duration / 86_400_000));
    return instantOf(addDays({ ...startWall, h: 0, mi: 0, s: 0 }, days), zone);
  }
  return instantOf(startWall, e.start.zone ?? zone) + duration;
}

const sameDay = (a: Wall, b: Wall) => a.y === b.y && a.m === b.m && a.d === b.d;
const cmpWall = (a: Wall, b: Wall) =>
  a.y - b.y || a.m - b.m || a.d - b.d || a.h - b.h || a.mi - b.mi || a.s - b.s;

/** The days of one month a MONTHLY or YEARLY rule picks. */
function monthDays(y: number, m: number, rule: IcsRule, base: Wall): number[] {
  const dim = daysInMonth(y, m);
  const fromMonthDay = (rule.byMonthDay ?? [])
    .map((n) => (n > 0 ? n : dim + n + 1))
    .filter((n) => n >= 1 && n <= dim);
  if (rule.byDay?.length) {
    const picked = new Set<number>();
    for (const bd of rule.byDay) {
      const all: number[] = [];
      for (let d = 1; d <= dim; d++) if (weekday({ y, m, d }) === bd.weekday) all.push(d);
      if (bd.ordinal === undefined) all.forEach((d) => picked.add(d));
      else {
        const d = bd.ordinal > 0 ? all[bd.ordinal - 1] : all[all.length + bd.ordinal];
        if (d !== undefined) picked.add(d);
      }
    }
    const days = [...picked];
    return (rule.byMonthDay?.length ? days.filter((d) => fromMonthDay.includes(d)) : days).sort(
      (a, b) => a - b,
    );
  }
  if (rule.byMonthDay?.length) return [...new Set(fromMonthDay)].sort((a, b) => a - b);
  return base.d <= dim ? [base.d] : [];
}

/**
 * Wall start times of a series, in order, from its first start. Calls `take` for each and stops
 * when it returns false.
 */
function walk(rule: IcsRule, base: Wall, take: (w: Wall) => boolean): 'done' | 'cut' {
  const at = (y: number, m: number, d: number): Wall => ({ ...base, y, m, d });
  const monthOk = (w: Wall) => !rule.byMonth?.length || rule.byMonth.includes(w.m);
  const emit = (w: Wall) => cmpWall(w, base) < 0 || take(w);
  switch (rule.freq) {
    case 'DAILY': {
      for (let p = 0; p < MAX_PERIODS; p++) {
        const w = addDays(base, p * rule.interval);
        if (!monthOk(w)) continue;
        if (rule.byMonthDay?.length) {
          const dim = daysInMonth(w.y, w.m);
          if (!rule.byMonthDay.some((n) => (n > 0 ? n : dim + n + 1) === w.d)) continue;
        }
        if (rule.byDay?.length && !rule.byDay.some((b) => b.weekday === weekday(w))) continue;
        if (!emit(w)) return 'done';
      }
      return 'cut';
    }
    case 'WEEKLY': {
      const days = rule.byDay?.length ? [...new Set(rule.byDay.map((b) => b.weekday))] : [weekday(base)];
      // Weeks start on Monday (WKST=MO, the default every major calendar sends).
      const offset = (weekday(base) + 6) % 7;
      const monday = addDays(base, -offset);
      const order = days.map((d) => (d + 6) % 7).sort((a, b) => a - b);
      for (let p = 0; p < MAX_PERIODS; p++) {
        const weekStart = addDays(monday, p * 7 * rule.interval);
        for (const o of order) {
          const w = addDays(weekStart, o);
          if (!monthOk(w)) continue;
          if (!emit(w)) return 'done';
        }
      }
      return 'cut';
    }
    case 'MONTHLY': {
      for (let p = 0; p < MAX_PERIODS; p++) {
        const total = base.m - 1 + p * rule.interval;
        const y = base.y + Math.floor(total / 12);
        const m = (total % 12) + 1;
        if (rule.byMonth?.length && !rule.byMonth.includes(m)) continue;
        for (const d of monthDays(y, m, rule, base)) if (!emit(at(y, m, d))) return 'done';
      }
      return 'cut';
    }
    case 'YEARLY': {
      const months = rule.byMonth?.length ? [...rule.byMonth].sort((a, b) => a - b) : [base.m];
      for (let p = 0; p < MAX_PERIODS; p++) {
        const y = base.y + p * rule.interval;
        for (const m of months) {
          const days =
            rule.byDay?.length || rule.byMonthDay?.length
              ? monthDays(y, m, rule, base)
              : base.d <= daysInMonth(y, m)
                ? [base.d]
                : [];
          for (const d of days) if (!emit(at(y, m, d))) return 'done';
        }
      }
      return 'cut';
    }
    default:
      return 'done';
  }
}

/** Expands every event into occurrences inside the range. */
export function expand(
  events: readonly IcsEvent[],
  range: CalendarRange,
  options: ExpandOptions,
): ExpandResult {
  const { zone } = options;
  const notes = new Set<string>();
  const out: CalendarEvent[] = [];
  let full = false;

  // Overrides (RECURRENCE-ID) by series uid and original start.
  const overrides = new Map<string, Map<number, IcsEvent>>();
  const masters: IcsEvent[] = [];
  for (const e of events) {
    if (e.recurrenceId) {
      const byStart = overrides.get(e.uid) ?? new Map<number, IcsEvent>();
      byStart.set(instant(e.recurrenceId, zone), e);
      overrides.set(e.uid, byStart);
    } else masters.push(e);
  }

  const push = (e: IcsEvent, start: number, end: number, originalStart: number, series: boolean) => {
    if (end < range.from || start >= range.to) return;
    if (end === start && (start < range.from || start >= range.to)) return;
    if (out.length >= MAX_OCCURRENCES) {
      full = true;
      return;
    }
    const joinUrl = findJoinLink([e.conference, e.location, e.url, e.description]);
    out.push({
      sourceId: options.sourceId,
      uid: series ? `${e.uid}@${originalStart}` : e.uid,
      ...(series ? { seriesUid: e.uid } : {}),
      start,
      end,
      allDay: e.start.date,
      title: e.title || 'Busy',
      ...(e.location ? { location: e.location } : {}),
      ...(e.description ? { description: e.description } : {}),
      ...(joinUrl ? { joinUrl } : {}),
      myResponse: responseOf(e, options.me),
      busy: !e.transparent,
      cancelled: e.status === 'CANCELLED',
      attendeeCount: e.attendees.length,
    });
  };

  const seenMasters = new Set<string>();
  for (const e of masters) {
    if (full) break;
    const duration = durationOf(e, zone);
    const first = instant(e.start, zone);
    const repeats = Boolean(e.rule || e.rdates.length);
    if (!repeats) {
      push(e, first, endOf(e.start.wall, e, zone, duration), first, false);
      continue;
    }
    // A uid seen twice without RECURRENCE-ID is a broken file; the first one wins.
    if (seenMasters.has(e.uid)) continue;
    seenMasters.add(e.uid);
    const ex = new Set(e.exdates.map((t) => instant(t, zone)));
    const exDays = e.exdates.filter((t) => t.date).map((t) => t.wall);
    const own = overrides.get(e.uid);
    const occurrence = (w: Wall) => {
      const start = e.start.date
        ? instantOf({ ...w, h: 0, mi: 0, s: 0 }, zone)
        : instantOf(w, e.start.zone ?? zone);
      if (ex.has(start) || exDays.some((d) => sameDay(d, w))) return;
      const override = own?.get(start);
      if (override) return; // pushed below, with its own times
      push(e, start, endOf(w, e, zone, duration), start, true);
    };

    const rule = e.rule;
    if (rule) {
      if (rule.unsupported.length)
        notes.add(
          `Some repeating events use rules Strukt doesn’t read (${rule.unsupported.slice(0, 3).join(', ')}). Only their first time shows.`,
        );
      const until = rule.until
        ? instant(rule.until, rule.until.zone ? zone : (e.start.zone ?? zone))
        : Infinity;
      let count = 0;
      if (rule.unsupported.length) occurrence(e.start.wall);
      else if (rule.freq === 'HOURLY' || rule.freq === 'MINUTELY') {
        const step = rule.interval * (rule.freq === 'HOURLY' ? 3_600_000 : 60_000);
        let i = 0;
        // Without a count, skip straight to the range instead of walking from the first start.
        if (rule.count === undefined && first < range.from)
          i = Math.max(0, Math.floor((range.from - first - duration) / step));
        for (let n = 0; n < MAX_STEPS; n++, i++) {
          const start = first + i * step;
          if (start > until || start >= range.to || full) break;
          if (rule.count !== undefined && i >= rule.count) break;
          if (!ex.has(start) && !own?.has(start)) push(e, start, start + duration, start, true);
        }
      } else if (['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY'].includes(rule.freq)) {
        const result = walk(rule, e.start.wall, (w) => {
          // Far before the range: count it without the zone lookup (any offset is under 2 days).
          const rough = Date.UTC(w.y, w.m - 1, w.d, w.h, w.mi, w.s);
          if (rough + duration + 2 * 86_400_000 < range.from && rough + 2 * 86_400_000 < until) {
            if (rule.count !== undefined && count >= rule.count) return false;
            count++;
            return true;
          }
          const start = e.start.date
            ? instantOf({ ...w, h: 0, mi: 0, s: 0 }, zone)
            : instantOf(w, e.start.zone ?? zone);
          if (start > until) return false;
          if (rule.count !== undefined && count >= rule.count) return false;
          count++;
          if (start >= range.to || full) return false;
          occurrence(w);
          return true;
        });
        if (result === 'cut')
          notes.add('A repeating event goes on longer than Strukt reads. Later times are left out.');
      } else {
        notes.add(
          `A repeating event repeats ${rule.freq.toLowerCase() || 'in a way'} Strukt doesn’t read. Only its first time shows.`,
        );
        occurrence(e.start.wall);
      }
    } else occurrence(e.start.wall);
    for (const rd of e.rdates) occurrence(rd.wall);
  }

  // Moved or changed occurrences, wherever they now fall.
  for (const [uid, byStart] of overrides) {
    for (const [originalStart, o] of byStart) {
      if (full) break;
      const duration = durationOf(o, zone);
      const start = instant(o.start, zone);
      push({ ...o, uid }, start, endOf(o.start.wall, o, zone, duration), originalStart, true);
    }
  }

  if (full) notes.add(`Only the first ${MAX_OCCURRENCES} events in this range are shown.`);
  out.sort((a, b) => a.start - b.start || a.uid.localeCompare(b.uid));
  return { events: out, notes: [...notes] };
}
