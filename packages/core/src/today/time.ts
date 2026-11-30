/**
 * Local days and times for Today. Every function takes the zone and the instant, so tests run on
 * a fake clock in any zone. Events are stored in UTC and blocks are rebuilt from them.
 */
export interface TodayClock {
  now: () => number;
  /** The IANA zone the day is planned in. */
  zone: () => string;
}

export const systemClock: TodayClock = {
  now: () => Date.now(),
  zone: () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
};

/** A clock that reads STRUKT_FAKE_NOW (epoch ms or ISO) when set, for e2e runs and soaks. */
export function envClock(env: NodeJS.ProcessEnv = process.env): TodayClock {
  const raw = env.STRUKT_FAKE_NOW;
  if (!raw) return systemClock;
  const fixed = /^\d+$/.test(raw) ? Number(raw) : Date.parse(raw);
  if (!Number.isFinite(fixed)) return systemClock;
  const started = Date.now();
  // The fake clock moves at the real pace from the time it names.
  return { now: () => fixed + (Date.now() - started), zone: systemClock.zone };
}

const parts = new Map<string, Intl.DateTimeFormat>();
function fmt(zone: string): Intl.DateTimeFormat {
  let f = parts.get(zone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: zone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      weekday: 'short',
    });
    parts.set(zone, f);
  }
  return f;
}

export interface LocalParts {
  date: string;
  y: number;
  m: number;
  d: number;
  h: number;
  mi: number;
  /** 0 Sunday to 6 Saturday. */
  weekday: number;
}

const WD: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

export function localParts(ms: number, zone: string): LocalParts {
  const p = fmt(zone).formatToParts(new Date(ms));
  const get = (t: string) => p.find((x) => x.type === t)?.value ?? '0';
  const y = Number(get('year'));
  const m = Number(get('month'));
  const d = Number(get('day'));
  return {
    date: `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`,
    y,
    m,
    d,
    h: Number(get('hour')) % 24,
    mi: Number(get('minute')),
    weekday: WD[get('weekday')] ?? 0,
  };
}

/** The local date (YYYY-MM-DD) at an instant. */
export const localDate = (ms: number, zone: string) => localParts(ms, zone).date;

/** The instant a local date and time happen. Times skipped by a DST change move forward. */
export function atLocal(date: string, hhmm: string, zone: string): number {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  const [h, mi] = parseHhmm(hhmm);
  const guess = Date.UTC(y, m - 1, d, h, mi);
  const offset = (ms: number) => {
    const p = localParts(ms, zone);
    return Date.UTC(p.y, p.m - 1, p.d, p.h, p.mi) - Math.floor(ms / 60_000) * 60_000;
  };
  const first = guess - offset(guess);
  const second = guess - offset(first);
  if (first === second) {
    const earlier = first - 3_600_000;
    const e = localParts(earlier, zone);
    if (Date.UTC(e.y, e.m - 1, e.d, e.h, e.mi) === guess) return earlier;
    return first;
  }
  return Math.max(first, second);
}

/** "09:30" to [9, 30]. Anything unreadable is 09:00. */
export function parseHhmm(text: string): [number, number] {
  const [h, m] = text.split(':').map(Number);
  if (
    h === undefined ||
    m === undefined ||
    !Number.isInteger(h) ||
    !Number.isInteger(m) ||
    h < 0 ||
    h > 24 ||
    m < 0 ||
    m > 59
  )
    return [9, 0];
  return [h, m];
}

/** The next local date. */
export function nextDate(date: string, days = 1): string {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  const t = new Date(Date.UTC(y, m - 1, d + days));
  return t.toISOString().slice(0, 10);
}

/** 0 Sunday to 6 Saturday for a local date. */
export const weekdayOf = (date: string) => new Date(`${date}T12:00:00Z`).getUTCDay();

/** Midnight to midnight of a local date. */
export function dayRange(date: string, zone: string): { from: number; to: number } {
  return { from: atLocal(date, '00:00', zone), to: atLocal(nextDate(date), '00:00', zone) };
}

/** A time of day as the app writes it ("10:24 AM"). */
export function clockTime(ms: number, zone: string): string {
  return new Date(ms).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: zone });
}

/** Minutes as people say them: "45 min", "1 h", "2 h 15 min". */
export function minutesText(minutes: number): string {
  const m = Math.max(0, Math.round(minutes));
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  const rest = m % 60;
  return rest ? `${h} h ${rest} min` : `${h} h`;
}

/** "in 12 min", "now", "12 min ago". */
export function relative(ms: number, now: number): string {
  const diff = Math.round((ms - now) / 60_000);
  if (diff === 0) return 'now';
  return diff > 0 ? `in ${minutesText(diff)}` : `${minutesText(-diff)} ago`;
}

/** The work days setting ("mon,tue,wed,thu,fri") as weekday numbers. */
export function workDaySet(text: string): Set<number> {
  const names = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
  const set = new Set<number>();
  for (const raw of text.toLowerCase().split(',')) {
    const i = names.indexOf(raw.trim().slice(0, 3));
    if (i >= 0) set.add(i);
  }
  return set.size ? set : new Set([1, 2, 3, 4, 5]);
}

/** The work day before a date (skipping days off), or undefined after two weeks of days off. */
export function previousWorkDay(date: string, workDays: Set<number>): string | undefined {
  for (let i = 1; i <= 14; i++) {
    const d = nextDate(date, -i);
    if (workDays.has(weekdayOf(d))) return d;
  }
  return undefined;
}
