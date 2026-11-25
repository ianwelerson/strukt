import { pino, type DestinationStream, type Logger, type LevelWithSilent } from 'pino';

export type { Logger } from 'pino';

export const REDACTED = '[redacted]';

/** Keys whose values never reach a log, at any depth. */
const SECRET_KEY =
  /token|secret|passw(or)?d|api[-_]?key|authorization|cookie|credential|private[-_]?key|session[-_]?key/i;

/** Values that look like credentials wherever they appear in text. */
const SECRET_PATTERNS: readonly RegExp[] = [
  /\bBearer\s+[\w.~+/=-]+/gi,
  /\bsk-ant-[\w-]{8,}/g,
  /\bsk-[A-Za-z0-9_-]{20,}/g,
  /\bgh[pousr]_[A-Za-z0-9]{20,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/g,
  /\blin_(api|oauth)_[A-Za-z0-9]{16,}/g,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\b[a-f0-9]{64}\b/g,
];

/** `token=…`, `api_key: …` and similar pairs inside free text. */
const SECRET_PAIR =
  /\b((?:access_|refresh_|auth_|id_)?token|secret|passw(?:or)?d|api[-_]?key)(\s*[=:]\s*)("[^"]*"|'[^']*'|[^\s&,;]+)/gi;

/** Query strings can carry preview or auth tokens, so links keep only their path. */
const URL_QUERY = /\b(https?:\/\/[^\s?#"'<>]+)\?[^\s#"'<>]*/g;

/** Removes anything that looks like a secret from free text. */
export function redactText(text: string): string {
  let out = text.replace(URL_QUERY, `$1?${REDACTED}`);
  out = out.replace(SECRET_PAIR, (_m, key: string, sep: string) => `${key}${sep}${REDACTED}`);
  for (const pattern of SECRET_PATTERNS) out = out.replace(pattern, REDACTED);
  return out;
}

/** Deep copy of `value` with secret keys and secret-looking strings replaced. */
export function redact<T>(value: T): T {
  return scrub(value, new WeakSet(), 0) as T;
}

function scrub(value: unknown, seen: WeakSet<object>, depth: number): unknown {
  if (typeof value === 'string') return redactText(value);
  if (value === null || typeof value !== 'object') return value;
  if (seen.has(value)) return '[circular]';
  if (depth > 12) return '[too deep]';
  seen.add(value);
  if (value instanceof Error) {
    const out: Record<string, unknown> = {
      type: value.name,
      message: redactText(value.message),
      stack: value.stack === undefined ? undefined : redactText(value.stack),
    };
    for (const [k, v] of Object.entries(value))
      out[k] = SECRET_KEY.test(k) ? REDACTED : scrub(v, seen, depth + 1);
    if (value.cause !== undefined) out.cause = scrub(value.cause, seen, depth + 1);
    return out;
  }
  if (Array.isArray(value)) return value.map((v) => scrub(v, seen, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) {
    out[k] = SECRET_KEY.test(k) && v !== null && v !== undefined ? REDACTED : scrub(v, seen, depth + 1);
  }
  return out;
}

/** Sees each line a logger writes, after redaction. */
export type LogTap = (line: string) => void;
let logTap: LogTap | undefined;

/**
 * Hands every line the loggers write (already redacted) to `tap` as well, or stops with
 * undefined. The diagnostics recorder counts warnings and errors this way (ADR 0033).
 */
export function setLogTap(tap: LogTap | undefined): void {
  logTap = tap;
}

/** The destination, plus the tap. Flushing goes to the destination. */
function tapped(destination: DestinationStream): DestinationStream {
  const d = destination as DestinationStream & { flush?: (cb?: () => void) => void; flushSync?: () => void };
  const out: DestinationStream & { flush?: (cb?: () => void) => void; flushSync?: () => void } = {
    write(line: string) {
      d.write(line);
      const tap = logTap;
      if (!tap) return;
      try {
        tap(line);
      } catch {
        // The recorder never breaks logging.
      }
    },
  };
  if (typeof d.flush === 'function') out.flush = (cb) => d.flush!(cb);
  if (typeof d.flushSync === 'function') out.flushSync = () => d.flushSync!();
  return out;
}

export interface LoggerOptions {
  name?: string;
  level?: LevelWithSilent;
  /** Write to this file (created with its folder). Defaults to stdout. */
  file?: string;
  /** Write to this stream instead (tests). */
  stream?: DestinationStream;
}

/** A pino logger that redacts secrets from every message and field before it is written. */
export function createLogger(options: LoggerOptions = {}): Logger {
  const destination =
    options.stream ??
    (options.file ? pino.destination({ dest: options.file, mkdir: true, sync: true }) : pino.destination(1));
  return pino(
    {
      name: options.name ?? 'strukt',
      level: options.level ?? 'info',
      base: { pid: process.pid },
      timestamp: pino.stdTimeFunctions.isoTime,
      // Errors are scrubbed by the log formatter below, so pino's own serializer is not needed.
      serializers: { err: (e: unknown) => e },
      formatters: { log: (obj) => redact(obj) },
      hooks: {
        logMethod(args, method) {
          const clean = args.map((a) => (typeof a === 'string' ? redactText(a) : a)) as typeof args;
          method.apply(this, clean);
        },
      },
    },
    tapped(destination),
  );
}
