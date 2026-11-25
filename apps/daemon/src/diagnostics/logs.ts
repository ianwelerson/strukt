import { redactText } from '@strukt/shared';

/** pino's numeric levels the recorder keeps. */
const LEVELS: Record<number, 'warn' | 'error' | 'fatal'> = { 40: 'warn', 50: 'error', 60: 'fatal' };

/**
 * The fields of a log line the recorder keeps. Everything else (titles, commands, inputs, any
 * text a field might carry) stays in the daemon log only.
 */
const KEPT = [
  'part',
  'name',
  'path',
  'job',
  'context',
  'code',
  'struktCode',
  'why',
  'reason',
  'providerId',
  'server',
  'tool',
  'source',
  'call',
  'repeated',
] as const;
/** Fields that tell lines with the same message apart (a failing server, a failing procedure). */
const KEYED = ['server', 'tool', 'source', 'path', 'code'] as const;
/** Most distinct lines kept between two samples. Past it, lines are only counted. */
const MAX_FINGERPRINTS = 200;
const TEXT_MAX = 300;

/** A line's message, a few short fields and its error: what the summary shows. */
export type LogExample = Record<string, unknown> & { msg: string };

export interface LogCount {
  kind: 'log';
  at: number;
  fingerprint: string;
  level: 'warn' | 'error' | 'fatal';
  count: number;
  firstAt: number;
  lastAt: number;
  example: LogExample;
  [key: string]: unknown;
}

const clip = (s: string) => {
  const t = redactText(s).replace(/\s+/g, ' ').trim();
  return t.length > TEXT_MAX ? `${t.slice(0, TEXT_MAX - 1)}…` : t;
};

/** Ids, numbers, paths and quoted values fold together, so the same line counts as one. */
export function normalizeMessage(text: string): string {
  return text
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '<id>')
    .replace(/\b[a-z]{2,8}_[A-Za-z0-9]{6,}\b/g, '<id>')
    .replace(/(?:\/[\w.@+-]+){2,}\/?/g, '<path>')
    .replace(/"[^"]{0,200}"|'[^']{0,200}'/g, '<text>')
    .replace(/\b0x[0-9a-f]+\b/gi, '<n>')
    .replace(/\b\d+(?:\.\d+)?\b/g, '<n>')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 200);
}

/** A short, stable id for a fingerprint text. */
function hash(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

/**
 * Warning and error lines, deduplicated: one entry per fingerprint (level, part, message, error
 * type and message with ids and numbers folded) with its count since the last drain.
 */
export class LogDedup {
  private rows = new Map<string, LogCount>();
  private dropped = 0;

  /** One line as pino wrote it (already redacted). Lines below warn are ignored cheaply. */
  feed(line: string, now: number = Date.now()): void {
    if (!/"level":\s*[456]0\b/.test(line)) return;
    let o: Record<string, unknown>;
    try {
      o = JSON.parse(line) as Record<string, unknown>;
    } catch {
      return;
    }
    const level = LEVELS[Number(o.level)];
    if (!level) return;
    const at = typeof o.time === 'string' ? Date.parse(o.time) || now : now;
    const msg = typeof o.msg === 'string' ? o.msg : '';
    const err = (o.err && typeof o.err === 'object' ? o.err : null) as Record<string, unknown> | null;
    const errType = typeof err?.type === 'string' ? err.type : undefined;
    const errMessage = typeof err?.message === 'string' ? err.message : undefined;
    const part = typeof o.part === 'string' ? o.part : typeof o.name === 'string' ? o.name : '';
    const keyed = KEYED.map((k) => (typeof o[k] === 'string' ? normalizeMessage(o[k]) : '')).join('/');
    const text = [
      level,
      part,
      normalizeMessage(msg),
      keyed,
      errType ?? '',
      normalizeMessage(errMessage ?? ''),
    ].join('|');
    const fingerprint = hash(text);
    const row = this.rows.get(fingerprint);
    if (row) {
      row.count++;
      row.lastAt = Math.max(row.lastAt, at);
      return;
    }
    if (this.rows.size >= MAX_FINGERPRINTS) {
      this.dropped++;
      return;
    }
    const example: LogExample = { msg: clip(msg) };
    for (const k of KEPT) {
      const v = o[k];
      if (typeof v === 'string') example[k] = clip(v).slice(0, 120);
      else if (typeof v === 'number' || typeof v === 'boolean') example[k] = v;
    }
    if (err) {
      example.err = {
        ...(errType ? { type: clip(errType).slice(0, 80) } : {}),
        ...(errMessage ? { message: clip(errMessage) } : {}),
        ...(typeof err.code === 'string' ? { code: clip(err.code).slice(0, 60) } : {}),
      };
    }
    this.rows.set(fingerprint, {
      kind: 'log',
      at,
      fingerprint,
      level,
      count: 1,
      firstAt: at,
      lastAt: at,
      example,
    });
  }

  /** The counts since the last drain, and lines past the cap that were only counted. */
  drain(at: number): { rows: LogCount[]; dropped: number } {
    const rows = [...this.rows.values()].map((r) => ({ ...r, at }));
    const dropped = this.dropped;
    this.rows.clear();
    this.dropped = 0;
    return { rows, dropped };
  }
}
