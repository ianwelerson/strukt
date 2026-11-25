import type { DashboardRow, StatusTone, ValueFormat } from '@strukt/shared/browser';

/** Reads a field, or a dotted path, from a row. */
export function field(row: DashboardRow | undefined, path: string | undefined): unknown {
  if (!row || !path) return undefined;
  let cur: unknown = row;
  for (const key of path.split('.')) {
    if (cur === null || typeof cur !== 'object') return undefined;
    cur = (cur as Record<string, unknown>)[key];
  }
  return cur;
}

/** A number from a field, or `null` when it isn't one (strings like "12.5" count). */
export function num(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && value.trim() !== '') {
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

/** Epoch ms from an ISO date or epoch ms (seconds are read as seconds). */
export function toTime(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value < 1e11 ? value * 1000 : value;
  if (typeof value === 'string' && value.trim()) {
    const t = Date.parse(value);
    return Number.isNaN(t) ? null : t;
  }
  return null;
}

const grouped = (n: number, digits: number) =>
  n.toLocaleString('en-US', { maximumFractionDigits: digits, minimumFractionDigits: 0 });

const digitsFor = (n: number) => (Math.abs(n) >= 100 ? 0 : Math.abs(n) >= 10 ? 1 : 2);

export function formatDuration(ms: number): string {
  const s = Math.round(Math.abs(ms) / 1000);
  const sign = ms < 0 ? '-' : '';
  if (ms === 0) return '0';
  if (Math.abs(ms) < 1000) return `${sign}${Math.round(Math.abs(ms))} ms`;
  if (s < 60) return `${sign}${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${sign}${m}m${s % 60 ? ` ${s % 60}s` : ''}`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${sign}${h}h${m % 60 ? ` ${m % 60}m` : ''}`;
  return `${sign}${Math.round(h / 24)}d`;
}

export function formatBytes(n: number): string {
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let v = Math.abs(n);
  let i = 0;
  while (v >= 1000 && i < units.length - 1) {
    v /= 1000;
    i++;
  }
  return `${n < 0 ? '-' : ''}${grouped(v, i ? 1 : 0)} ${units[i]}`;
}

/** Formats a value for a widget. Never returns "undefined" or "NaN": missing values show as a dash. */
export function formatValue(value: unknown, format: ValueFormat = 'number', currency = 'USD'): string {
  if (format === 'text') return value === null || value === undefined || value === '' ? '—' : String(value);
  const n = num(value);
  if (n === null) return value === null || value === undefined || value === '' ? '—' : String(value);
  switch (format) {
    case 'percent':
      return `${grouped(n, Math.abs(n) >= 99 && Math.abs(n) < 100 ? 2 : digitsFor(n))}%`;
    case 'ratio':
      return `${grouped(n * 100, digitsFor(n * 100))}%`;
    case 'duration':
      return formatDuration(n);
    case 'bytes':
      return formatBytes(n);
    case 'money':
      try {
        return n.toLocaleString('en-US', {
          style: 'currency',
          currency,
          maximumFractionDigits: Math.abs(n) >= 10 ? 0 : 2,
          minimumFractionDigits: 0,
        });
      } catch {
        return `${grouped(n, 2)} ${currency}`;
      }
    default:
      return grouped(n, digitsFor(n));
  }
}

/** An age next to an item: now, 12m, 3h, 2d, 5w. */
export function formatAge(time: number | null, now: number): string {
  if (time === null) return '—';
  const s = Math.max(0, Math.round((now - time) / 1000));
  if (s < 60) return 'now';
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h}h`;
  const d = Math.floor(h / 24);
  return d < 14 ? `${d}d` : `${Math.floor(d / 7)}w`;
}

/** How old the data is, in words: "Updated 2 min ago". */
export function formatUpdated(time: number | undefined, now: number): string {
  if (time === undefined) return 'Not refreshed yet';
  const s = Math.max(0, Math.round((now - time) / 1000));
  if (s < 60) return 'Updated just now';
  const m = Math.round(s / 60);
  if (m < 60) return `Updated ${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 48) return `Updated ${h} h ago`;
  return `Updated ${Math.round(h / 24)} days ago`;
}

const DAY = 86_400_000;
/** An axis or hover label for a time: "Nov 3", or "14:00" when the points are hours apart. */
export function formatTime(time: number, spanMs: number): string {
  const d = new Date(time);
  if (spanMs < 2 * DAY)
    return d.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false });
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

/** A label for an x value: a formatted date for times, the text otherwise. */
export function xLabel(value: unknown, spanMs: number): string {
  if (typeof value === 'string' && !/^\d{4}-\d{2}-\d{2}/.test(value)) return value || '—';
  const t = toTime(value);
  return t === null ? formatValue(value, 'text') : formatTime(t, spanMs);
}

// ---------- status ----------

const DEFAULT_TONES: Record<string, StatusTone> = {};
const tones = (tone: StatusTone, words: string) => words.split(' ').forEach((w) => (DEFAULT_TONES[w] = tone));
tones(
  'ok',
  'ok up ready success succeeded successful healthy resolved passed pass active online done complete completed operational green',
);
tones('warn', 'warn warning degraded slow open acknowledged partial pending_review flaky yellow');
tones(
  'bad',
  'bad error errored failed failure fail down critical outage canceled_by_error red unhealthy offline',
);
tones('run', 'run running building queued pending in_progress started deploying initializing');
tones('off', 'off paused canceled cancelled skipped disabled maintenance archived stopped');

/** The tone for a state value: the spec's map first, then common words, then unknown. */
export function statusTone(value: unknown, map?: Readonly<Record<string, StatusTone>>): StatusTone {
  if (value === null || value === undefined) return 'unknown';
  const raw = String(value);
  if (map && raw in map) return map[raw]!;
  const lower = raw.toLowerCase();
  if (map) {
    const hit = Object.entries(map).find(([k]) => k.toLowerCase() === lower);
    if (hit) return hit[1];
  }
  return DEFAULT_TONES[lower.replace(/[\s-]+/g, '_')] ?? 'unknown';
}

/** A readable label for a raw state: "READY" → "Ready", "in_progress" → "In progress". */
export function statusLabel(value: unknown): string {
  if (value === null || value === undefined || value === '') return 'Unknown';
  const s = String(value).replace(/[_-]+/g, ' ').trim().toLowerCase();
  return s.charAt(0).toUpperCase() + s.slice(1);
}

// ---------- axes ----------

export function niceStep(x: number): number {
  if (!(x > 0)) return 1;
  const p = 10 ** Math.floor(Math.log10(x));
  const f = x / p;
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * p;
}

const TIME_STEPS = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 21600, 43200, 86400].map(
  (s) => s * 1000,
);

/** Ticks from 0 to a iteration top above `max`, about four of them; durations step in whole time units. */
export function yTicks(max: number, format?: ValueFormat): { ticks: number[]; top: number } {
  if (!(max > 0)) return { ticks: [0, 1], top: 1 };
  const step =
    format === 'duration' && max >= 3000
      ? (TIME_STEPS.find((s) => s >= max / 3) ?? niceStep(max / 3))
      : niceStep(max / 3);
  const ticks: number[] = [];
  for (let v = 0; v <= max + 1e-9; v += step) ticks.push(Number(v.toPrecision(12)));
  if (ticks[ticks.length - 1]! < max) ticks.push(Number((ticks[ticks.length - 1]! + step).toPrecision(12)));
  return { ticks, top: ticks[ticks.length - 1]! };
}
