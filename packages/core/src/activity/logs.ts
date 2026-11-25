import { redact, redactText } from '@strukt/shared';
import { open } from 'node:fs/promises';
import { z } from 'zod';

/** Pino's levels, by number. */
const LEVELS: Record<number, LogLevel> = {
  10: 'trace',
  20: 'debug',
  30: 'info',
  40: 'warn',
  50: 'error',
  60: 'fatal',
};
export const LOG_LEVELS = ['debug', 'info', 'warn', 'error'] as const;
export type LogLevel = 'trace' | 'debug' | 'info' | 'warn' | 'error' | 'fatal';
const RANK: Record<LogLevel, number> = { trace: 10, debug: 20, info: 30, warn: 40, error: 50, fatal: 60 };

export const LogsInput = z
  .object({
    /** This level and above. */
    level: z.enum(LOG_LEVELS).default('info'),
    /** Only lines whose message, part or details contain this text. */
    text: z.string().max(200).optional(),
    limit: z.number().int().min(1).max(1000).default(300),
  })
  .default({ level: 'info', limit: 300 });

export interface LogLine {
  at: number;
  level: LogLevel;
  /** Which part of the daemon wrote it (`governor`, `spaces`…). */
  part: string | null;
  message: string;
  /** Everything else on the line, redacted again before it leaves the daemon. */
  details: Record<string, unknown>;
}

/** How much of the end of the log is read: enough for a day of normal logging. */
const TAIL_BYTES = 2 * 1024 * 1024;

/**
 * The daemon's log, newest first, filtered by level and text. Lines are redacted when written;
 * they are redacted again here so nothing secret reaches a window.
 */
export async function readLogs(
  file: string,
  input: z.input<typeof LogsInput> = {},
): Promise<{ lines: LogLine[]; file: string }> {
  const { level, text, limit } = LogsInput.parse(input);
  let raw: string;
  try {
    const handle = await open(file, 'r');
    try {
      const { size } = await handle.stat();
      const start = Math.max(0, size - TAIL_BYTES);
      const buffer = Buffer.alloc(size - start);
      await handle.read(buffer, 0, buffer.length, start);
      raw = buffer.toString('utf8');
      if (start > 0) raw = raw.slice(raw.indexOf('\n') + 1);
    } finally {
      await handle.close();
    }
  } catch {
    return { lines: [], file };
  }
  const needle = text?.trim().toLowerCase();
  const lines: LogLine[] = [];
  const rows = raw.split('\n');
  for (let i = rows.length - 1; i >= 0 && lines.length < limit; i--) {
    const row = rows[i]!.trim();
    if (!row) continue;
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(row) as Record<string, unknown>;
    } catch {
      parsed = { msg: row, level: 30, time: 0 };
    }
    const lvl = LEVELS[Number(parsed.level)] ?? 'info';
    if (RANK[lvl] < RANK[level]) continue;
    const { level: _l, time, msg, part, pid: _p, hostname: _h, ...rest } = parsed;
    const line: LogLine = {
      at: typeof time === 'number' ? time : Date.parse(String(time)) || 0,
      level: lvl,
      part: typeof part === 'string' ? part : null,
      message: redactText(String(msg ?? '')),
      details: redact(rest),
    };
    if (needle && !JSON.stringify(line).toLowerCase().includes(needle)) continue;
    lines.push(line);
  }
  return { lines, file };
}
