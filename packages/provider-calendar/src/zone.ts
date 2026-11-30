/**
 * Wall-clock times in a time zone, through Intl (no time zone database of our own). A wall time
 * is kept as fields so recurrence steps days and months, not milliseconds, and a weekly 09:00
 * stays 09:00 across a daylight saving change.
 */
export interface Wall {
  y: number;
  /** 1 to 12. */
  m: number;
  d: number;
  h: number;
  mi: number;
  s: number;
}

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(zone: string): Intl.DateTimeFormat {
  let f = formatters.get(zone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: zone,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
    });
    formatters.set(zone, f);
  }
  return f;
}

/** Windows zone names some calendar servers send, mapped to IANA names. */
const WINDOWS: Record<string, string> = {
  'Eastern Standard Time': 'America/New_York',
  'Central Standard Time': 'America/Chicago',
  'Mountain Standard Time': 'America/Denver',
  'US Mountain Standard Time': 'America/Phoenix',
  'Pacific Standard Time': 'America/Los_Angeles',
  'Alaskan Standard Time': 'America/Anchorage',
  'Hawaiian Standard Time': 'Pacific/Honolulu',
  'Atlantic Standard Time': 'America/Halifax',
  'E. South America Standard Time': 'America/Sao_Paulo',
  'Argentina Standard Time': 'America/Buenos_Aires',
  'Central Standard Time (Mexico)': 'America/Mexico_City',
  'GMT Standard Time': 'Europe/London',
  'Greenwich Standard Time': 'Atlantic/Reykjavik',
  'W. Europe Standard Time': 'Europe/Berlin',
  'Romance Standard Time': 'Europe/Paris',
  'Central Europe Standard Time': 'Europe/Budapest',
  'Central European Standard Time': 'Europe/Warsaw',
  'E. Europe Standard Time': 'Europe/Chisinau',
  'FLE Standard Time': 'Europe/Kiev',
  'GTB Standard Time': 'Europe/Bucharest',
  'Russian Standard Time': 'Europe/Moscow',
  'Turkey Standard Time': 'Europe/Istanbul',
  'Israel Standard Time': 'Asia/Jerusalem',
  'South Africa Standard Time': 'Africa/Johannesburg',
  'Arabian Standard Time': 'Asia/Dubai',
  'India Standard Time': 'Asia/Kolkata',
  'China Standard Time': 'Asia/Shanghai',
  'Singapore Standard Time': 'Asia/Singapore',
  'Tokyo Standard Time': 'Asia/Tokyo',
  'Korea Standard Time': 'Asia/Seoul',
  'AUS Eastern Standard Time': 'Australia/Sydney',
  'New Zealand Standard Time': 'Pacific/Auckland',
  UTC: 'UTC',
  'Coordinated Universal Time': 'UTC',
};

/** An IANA name Intl knows for a TZID, or undefined. */
export function resolveZone(tzid: string | undefined): string | undefined {
  if (!tzid) return undefined;
  // Some servers prefix the name with a path ("/mozilla.org/20050126_1/America/New_York").
  const trimmed = tzid.replace(/^"|"$/g, '');
  const candidates = [trimmed, WINDOWS[trimmed], trimmed.split('/').slice(-2).join('/')];
  for (const c of candidates) {
    if (!c) continue;
    try {
      formatter(c);
      return c;
    } catch {
      // Not a zone Intl knows.
    }
  }
  return undefined;
}

/** The wall clock in a zone at an instant. */
export function wallAt(ms: number, zone: string): Wall {
  const parts = formatter(zone).formatToParts(new Date(ms));
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  return {
    y: get('year'),
    m: get('month'),
    d: get('day'),
    h: get('hour') % 24,
    mi: get('minute'),
    s: get('second'),
  };
}

const asUtc = (w: Wall) => Date.UTC(w.y, w.m - 1, w.d, w.h, w.mi, w.s);

/** The zone's offset from UTC at an instant, in ms. */
export function offsetAt(ms: number, zone: string): number {
  return asUtc(wallAt(ms, zone)) - Math.floor(ms / 1000) * 1000;
}

/**
 * The instant a wall time happens in a zone. A time skipped by a spring-forward change moves
 * forward by the gap; a time that happens twice in a fall-back change is the first one.
 */
export function instantOf(w: Wall, zone: string): number {
  if (zone === 'UTC') return asUtc(w);
  const guess = asUtc(w);
  const first = guess - offsetAt(guess, zone);
  const second = guess - offsetAt(first, zone);
  if (first === second) {
    // Fall back: an hour earlier may show the same wall time; take the earlier instant.
    const earlier = first - 3_600_000;
    if (asUtc(wallAt(earlier, zone)) === guess) return earlier;
    return first;
  }
  // Spring forward: the wall time doesn't exist. Use the later offset, as calendars do.
  return Math.max(first, second);
}

/** Adds days to a wall date, keeping its time of day. */
export function addDays(w: Wall, days: number): Wall {
  const t = new Date(Date.UTC(w.y, w.m - 1, w.d + days));
  return { ...w, y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate() };
}

/** 0 Sunday to 6 Saturday. */
export const weekday = (w: Pick<Wall, 'y' | 'm' | 'd'>) => new Date(Date.UTC(w.y, w.m - 1, w.d)).getUTCDay();

export const daysInMonth = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();

/** The local zone of this process. */
export const localZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
