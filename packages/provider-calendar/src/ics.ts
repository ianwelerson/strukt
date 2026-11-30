/**
 * A bounded ICS reader (ADR 0076). It reads VEVENTs and nothing else, scans every line by hand
 * (no regular expression that can backtrack on input), and keeps only what Today needs.
 */
import { resolveZone, type Wall } from './zone';

export interface IcsProperty {
  name: string;
  params: Record<string, string>;
  value: string;
}

/** A time as written: a date (all day), a UTC time, a time in a zone, or a floating time. */
export interface IcsTime {
  wall: Wall;
  /** True for VALUE=DATE. */
  date: boolean;
  /** 'UTC', an IANA zone, or undefined for floating (the reader's zone). */
  zone?: string;
  /** The TZID as written when no zone matched it. */
  unknownZone?: string;
}

export interface IcsRule {
  freq: string;
  interval: number;
  count?: number;
  until?: IcsTime;
  byDay?: { weekday: number; ordinal?: number }[];
  byMonthDay?: number[];
  byMonth?: number[];
  /** Parts this reader doesn't expand (BYSETPOS, BYWEEKNO, BYYEARDAY, BYHOUR...). */
  unsupported: string[];
}

export interface IcsEvent {
  uid: string;
  start: IcsTime;
  end?: IcsTime;
  /** DURATION in ms, when there is no DTEND. */
  durationMs?: number;
  title: string;
  location?: string;
  description?: string;
  url?: string;
  conference?: string;
  status?: string;
  transparent: boolean;
  rule?: IcsRule;
  exdates: IcsTime[];
  rdates: IcsTime[];
  recurrenceId?: IcsTime;
  attendees: { address: string; partstat: string }[];
  organizer?: string;
}

export interface IcsParseResult {
  events: IcsEvent[];
  notes: string[];
}

/** Longest line kept after unfolding; anything longer is cut there. */
const MAX_LINE = 64 * 1024;
/** Events read from one file. */
export const MAX_EVENTS = 20_000;
/** Attendees counted per event. */
const MAX_ATTENDEES = 2_000;

/** Joins folded lines (a line starting with a space or tab continues the one before). */
export function unfold(text: string): string[] {
  const out: string[] = [];
  let current = '';
  let start = 0;
  const len = text.length;
  for (let i = 0; i <= len; i++) {
    const c = i < len ? text.charCodeAt(i) : 10;
    if (c !== 10) continue;
    let line = text.slice(start, i);
    if (line.endsWith('\r')) line = line.slice(0, -1);
    start = i + 1;
    if (line.startsWith(' ') || line.startsWith('\t')) {
      if (current.length < MAX_LINE) current += line.slice(1);
    } else {
      if (current) out.push(current.length > MAX_LINE ? current.slice(0, MAX_LINE) : current);
      current = line;
    }
  }
  if (current) out.push(current.length > MAX_LINE ? current.slice(0, MAX_LINE) : current);
  return out;
}

/** Splits `NAME;P1=a;P2="b:c":value`, honouring quoted parameter values. */
export function parseLine(line: string): IcsProperty | undefined {
  let i = 0;
  const len = line.length;
  while (i < len && line[i] !== ';' && line[i] !== ':') i++;
  if (i >= len) return undefined;
  const name = line.slice(0, i).toUpperCase();
  const params: Record<string, string> = {};
  while (i < len && line[i] === ';') {
    i++;
    const keyStart = i;
    while (i < len && line[i] !== '=' && line[i] !== ';' && line[i] !== ':') i++;
    const key = line.slice(keyStart, i).toUpperCase();
    let value = '';
    if (line[i] === '=') {
      i++;
      const parts: string[] = [];
      for (;;) {
        if (line[i] === '"') {
          const close = line.indexOf('"', i + 1);
          if (close < 0) return undefined;
          parts.push(line.slice(i + 1, close));
          i = close + 1;
        } else {
          const vStart = i;
          while (i < len && line[i] !== ';' && line[i] !== ':' && line[i] !== ',') i++;
          parts.push(line.slice(vStart, i));
        }
        if (line[i] === ',') {
          i++;
          continue;
        }
        break;
      }
      value = parts.join(',');
    }
    if (key) params[key] = value;
  }
  if (line[i] !== ':') return undefined;
  return { name, params, value: line.slice(i + 1) };
}

/** TEXT values: \n, \N, \\, \; and \, unescaped. */
export function unescapeText(value: string): string {
  if (!value.includes('\\')) return value;
  let out = '';
  for (let i = 0; i < value.length; i++) {
    const c = value[i];
    if (c !== '\\' || i === value.length - 1) {
      out += c;
      continue;
    }
    const n = value[++i];
    out += n === 'n' || n === 'N' ? '\n' : n;
  }
  return out;
}

const digits = (s: string, from: number, count: number): number | undefined => {
  let n = 0;
  for (let i = from; i < from + count; i++) {
    const c = s.charCodeAt(i) - 48;
    if (!(c >= 0 && c <= 9)) return undefined;
    n = n * 10 + c;
  }
  return n;
};

/** A DATE (20261130) or DATE-TIME (20261130T090000, with Z for UTC). */
export function parseTime(value: string, params: Record<string, string>): IcsTime | undefined {
  const v = value.trim();
  const y = digits(v, 0, 4);
  const m = digits(v, 4, 2);
  const d = digits(v, 6, 2);
  if (y === undefined || m === undefined || d === undefined || m < 1 || m > 12 || d < 1 || d > 31)
    return undefined;
  if (v.length === 8 || params.VALUE === 'DATE') return { wall: { y, m, d, h: 0, mi: 0, s: 0 }, date: true };
  if (v[8] !== 'T') return undefined;
  const h = digits(v, 9, 2);
  const mi = digits(v, 11, 2);
  const s = digits(v, 13, 2) ?? 0;
  if (h === undefined || mi === undefined || h > 24 || mi > 59 || s > 60) return undefined;
  const wall = { y, m, d, h, mi, s: Math.min(s, 59) };
  if (v.endsWith('Z')) return { wall, date: false, zone: 'UTC' };
  const tzid = params.TZID;
  if (!tzid) return { wall, date: false };
  const zone = resolveZone(tzid);
  return zone ? { wall, date: false, zone } : { wall, date: false, unknownZone: tzid };
}

/** An RFC 5545 duration (P1DT2H30M, -PT15M) in ms. */
export function parseDuration(value: string): number | undefined {
  let i = 0;
  let sign = 1;
  const v = value.trim().toUpperCase();
  if (v[i] === '+' || v[i] === '-') sign = v[i++] === '-' ? -1 : 1;
  if (v[i++] !== 'P') return undefined;
  let total = 0;
  let inTime = false;
  let num = '';
  for (; i < v.length; i++) {
    const c = v[i]!;
    if (c === 'T') {
      inTime = true;
      continue;
    }
    if (c >= '0' && c <= '9') {
      if (num.length > 9) return undefined;
      num += c;
      continue;
    }
    const n = Number(num || 'x');
    if (!Number.isFinite(n)) return undefined;
    num = '';
    if (c === 'W') total += n * 7 * 86_400_000;
    else if (c === 'D') total += n * 86_400_000;
    else if (c === 'H' && inTime) total += n * 3_600_000;
    else if (c === 'M' && inTime) total += n * 60_000;
    else if (c === 'S' && inTime) total += n * 1000;
    else return undefined;
  }
  return num ? undefined : sign * total;
}

const WEEKDAYS: Record<string, number> = { SU: 0, MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6 };

export function parseRule(value: string): IcsRule | undefined {
  const rule: IcsRule = { freq: '', interval: 1, unsupported: [] };
  for (const part of value.split(';')) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    const key = part.slice(0, eq).toUpperCase();
    const val = part.slice(eq + 1).toUpperCase();
    const ints = () =>
      val
        .split(',')
        .slice(0, 64)
        .map(Number)
        .filter((n) => Number.isInteger(n) && n !== 0);
    switch (key) {
      case 'FREQ':
        rule.freq = val;
        break;
      case 'INTERVAL': {
        const n = Number(val);
        rule.interval = Number.isInteger(n) && n > 0 && n < 10_000 ? n : 1;
        break;
      }
      case 'COUNT': {
        const n = Number(val);
        if (Number.isInteger(n) && n > 0) rule.count = Math.min(n, 100_000);
        break;
      }
      case 'UNTIL': {
        const t = parseTime(val, {});
        if (t) rule.until = t;
        break;
      }
      case 'BYDAY': {
        const days: { weekday: number; ordinal?: number }[] = [];
        for (const raw of val.split(',').slice(0, 64)) {
          const code = raw.slice(-2);
          const wd = WEEKDAYS[code];
          if (wd === undefined) continue;
          const ord = raw.slice(0, -2);
          if (!ord) days.push({ weekday: wd });
          else {
            const n = Number(ord);
            if (Number.isInteger(n) && n !== 0 && Math.abs(n) <= 53) days.push({ weekday: wd, ordinal: n });
          }
        }
        if (days.length) rule.byDay = days;
        break;
      }
      case 'BYMONTHDAY':
        rule.byMonthDay = ints().filter((n) => Math.abs(n) <= 31);
        break;
      case 'BYMONTH':
        rule.byMonth = ints().filter((n) => n >= 1 && n <= 12);
        break;
      case 'WKST':
        break;
      default:
        rule.unsupported.push(key);
    }
  }
  return rule.freq ? rule : undefined;
}

const mailto = (v: string) => {
  const s = v.trim();
  return (s.toLowerCase().startsWith('mailto:') ? s.slice(7) : s).toLowerCase();
};

/** Reads every VEVENT. Lines outside an event, and other components, are skipped. */
export function parseIcs(text: string): IcsParseResult {
  const notes: string[] = [];
  const events: IcsEvent[] = [];
  let current:
    (Partial<IcsEvent> & { attendees: IcsEvent['attendees']; exdates: IcsTime[]; rdates: IcsTime[] }) | null =
    null;
  /** Components nested inside the event (VALARM), skipped. */
  let nested = 0;
  let skippedUnknownZone = false;
  let dropped = 0;
  for (const line of unfold(text)) {
    const prop = parseLine(line);
    if (!prop) continue;
    if (prop.name === 'BEGIN') {
      const what = prop.value.trim().toUpperCase();
      if (current) nested++;
      else if (what === 'VEVENT') current = { attendees: [], exdates: [], rdates: [], transparent: false };
      continue;
    }
    if (prop.name === 'END') {
      if (!current) continue;
      if (nested > 0) {
        nested--;
        continue;
      }
      if (prop.value.trim().toUpperCase() === 'VEVENT') {
        if (current.uid && current.start) {
          if (events.length < MAX_EVENTS) events.push({ title: '', ...current } as IcsEvent);
          else dropped++;
        }
        current = null;
      }
      continue;
    }
    if (!current || nested > 0) continue;
    const { name, params, value } = prop;
    switch (name) {
      case 'UID':
        current.uid = value.trim().slice(0, 512);
        break;
      case 'DTSTART': {
        const t = parseTime(value, params);
        if (t) current.start = t;
        if (t?.unknownZone) skippedUnknownZone = true;
        break;
      }
      case 'DTEND': {
        const t = parseTime(value, params);
        if (t) current.end = t;
        break;
      }
      case 'DURATION': {
        const ms = parseDuration(value);
        if (ms !== undefined && ms >= 0) current.durationMs = ms;
        break;
      }
      case 'SUMMARY':
        current.title = unescapeText(value).slice(0, 500);
        break;
      case 'LOCATION':
        current.location = unescapeText(value).slice(0, 2000);
        break;
      case 'DESCRIPTION':
        current.description = unescapeText(value).slice(0, 8000);
        break;
      case 'URL':
        current.url = value.trim().slice(0, 2000);
        break;
      case 'X-GOOGLE-CONFERENCE':
      case 'CONFERENCE':
        current.conference = value.trim().slice(0, 2000);
        break;
      case 'STATUS':
        current.status = value.trim().toUpperCase();
        break;
      case 'TRANSP':
        current.transparent = value.trim().toUpperCase() === 'TRANSPARENT';
        break;
      case 'RRULE': {
        const rule = parseRule(value);
        if (rule) current.rule = rule;
        break;
      }
      case 'EXDATE':
      case 'RDATE':
        for (const v of value.split(',').slice(0, 1000)) {
          const t = parseTime(v, params);
          if (t) (name === 'EXDATE' ? current.exdates : current.rdates).push(t);
        }
        break;
      case 'RECURRENCE-ID': {
        const t = parseTime(value, params);
        if (t) current.recurrenceId = t;
        break;
      }
      case 'ATTENDEE':
        if (current.attendees.length < MAX_ATTENDEES)
          current.attendees.push({
            address: mailto(value),
            partstat: (params.PARTSTAT ?? 'NEEDS-ACTION').toUpperCase(),
          });
        break;
      case 'ORGANIZER':
        current.organizer = mailto(value);
        break;
      default:
        break;
    }
  }
  if (dropped) notes.push(`${dropped} events past the first ${MAX_EVENTS} were left out.`);
  if (skippedUnknownZone)
    notes.push('Some events use a time zone Strukt doesn’t know. They show in your own time zone.');
  return { events, notes };
}
