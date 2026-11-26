/**
 * When a scheduled brief adds itself to the queue (D34.3): every so many minutes, or on a
 * five-field cron line (minute, hour, day of month, month, day of week) in the Mac's local time.
 */

/** The shortest interval a brief may repeat at. */
export const MIN_EVERY_MINUTES = 5;

export interface CronFields {
  minute: Set<number>;
  hour: Set<number>;
  dayOfMonth: Set<number>;
  month: Set<number>;
  dayOfWeek: Set<number>;
  /** Day of month and day of week were both given: either may match (cron's rule). */
  eitherDay: boolean;
}

const RANGES: [number, number][] = [
  [0, 59],
  [0, 23],
  [1, 31],
  [1, 12],
  [0, 7],
];
const NAMES = ['minute', 'hour', 'day of month', 'month', 'day of week'];
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

function field(text: string, index: number): Set<number> {
  const [lo, hi] = RANGES[index]!;
  const out = new Set<number>();
  const value = (raw: string): number => {
    const lower = raw.toLowerCase();
    let n = NaN;
    if (index === 3 && MONTHS.includes(lower)) n = MONTHS.indexOf(lower) + 1;
    else if (index === 4 && DAYS.includes(lower)) n = DAYS.indexOf(lower);
    else if (/^\d+$/.test(raw)) n = Number(raw);
    if (!Number.isInteger(n) || n < lo || n > hi)
      throw new Error(`"${raw}" is not a ${NAMES[index]} (${lo} to ${hi}).`);
    return n;
  };
  for (const part of text.split(',')) {
    const [range, stepText] = part.split('/');
    const step = stepText === undefined ? 1 : Number(stepText);
    if (!Number.isInteger(step) || step < 1)
      throw new Error(`"${part}" has a step that isn't a whole number.`);
    let from: number;
    let to: number;
    if (range === '*') [from, to] = [lo, hi];
    else if (range!.includes('-')) {
      const [a, b] = range!.split('-');
      [from, to] = [value(a!), value(b!)];
      if (from > to) throw new Error(`"${part}" runs backwards.`);
    } else {
      from = value(range!);
      to = stepText === undefined ? from : hi;
    }
    for (let n = from; n <= to; n += step) out.add(index === 4 && n === 7 ? 0 : n);
  }
  return out;
}

/** Reads a five-field cron line. Throws with a plain message when it can't. */
export function parseCron(line: string): CronFields {
  const parts = line.trim().split(/\s+/);
  if (parts.length !== 5)
    throw new Error('A schedule has five parts: minute, hour, day of month, month and day of week.');
  const [minute, hour, dayOfMonth, month, dayOfWeek] = parts.map((p, i) => field(p, i)) as [
    Set<number>,
    Set<number>,
    Set<number>,
    Set<number>,
    Set<number>,
  ];
  return {
    minute,
    hour,
    dayOfMonth,
    month,
    dayOfWeek,
    // Standard cron: a day field that starts with * (such as */2) doesn't restrict on its own.
    eitherDay: !parts[2]!.startsWith('*') && !parts[4]!.startsWith('*'),
  };
}

function matches(c: CronFields, d: Date): boolean {
  if (!c.minute.has(d.getMinutes()) || !c.hour.has(d.getHours()) || !c.month.has(d.getMonth() + 1))
    return false;
  const dom = c.dayOfMonth.has(d.getDate());
  const dow = c.dayOfWeek.has(d.getDay());
  return c.eitherDay ? dom || dow : dom && dow;
}

/** The first minute after `after` the cron line matches, in local time; null within a year. */
export function nextCron(line: string | CronFields, after: number): number | null {
  const c = typeof line === 'string' ? parseCron(line) : line;
  const d = new Date(after);
  d.setSeconds(0, 0);
  d.setMinutes(d.getMinutes() + 1);
  const end = after + 366 * 24 * 60 * 60_000;
  while (d.getTime() <= end) {
    if (!c.month.has(d.getMonth() + 1)) {
      d.setMonth(d.getMonth() + 1, 1);
      d.setHours(0, 0, 0, 0);
      continue;
    }
    const dayOk = c.eitherDay
      ? c.dayOfMonth.has(d.getDate()) || c.dayOfWeek.has(d.getDay())
      : c.dayOfMonth.has(d.getDate()) && c.dayOfWeek.has(d.getDay());
    if (!dayOk) {
      d.setDate(d.getDate() + 1);
      d.setHours(0, 0, 0, 0);
      continue;
    }
    if (!c.hour.has(d.getHours())) {
      d.setHours(d.getHours() + 1, 0, 0, 0);
      continue;
    }
    if (matches(c, d)) return d.getTime();
    d.setMinutes(d.getMinutes() + 1);
  }
  return null;
}

/** How a brief repeats. */
export type BriefSchedule = { kind: 'every'; minutes: number } | { kind: 'cron'; cron: string };

/** When a schedule fires next after `after`. */
export function nextRun(schedule: BriefSchedule, after: number): number | null {
  if (schedule.kind === 'every') return after + Math.max(MIN_EVERY_MINUTES, schedule.minutes) * 60_000;
  return nextCron(schedule.cron, after);
}
