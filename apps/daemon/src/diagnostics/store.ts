import { appendFileSync, chmodSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';

/**
 * One line of a samples file: a sample, a log fingerprint's count, or a pause. A sample may mark
 * `sleeps` (the Mac slept) and count `spannedSleep` timings left out because they spanned one.
 */
export interface DiagnosticsRecord {
  kind: 'sample' | 'log' | 'paused' | 'started' | 'stopped';
  at: number;
  [key: string]: unknown;
}

export interface StoreUsage {
  bytes: number;
  files: number;
  oldestAt: number | null;
  newestAt: number | null;
}

export interface DiagnosticsStore {
  readonly dir: string;
  /** Appends records to the current hour's file. Returns the bytes written. */
  append(records: readonly DiagnosticsRecord[], now: number): number;
  /** Records from `from` to `to` (inclusive), oldest first, at most `limit` (the newest kept). */
  read(from: number, to: number, limit?: number): DiagnosticsRecord[];
  usage(): StoreUsage;
  /**
   * Removes hour files older than `maxAgeMs`, then the oldest while the folder is over `maxBytes`
   * (never the newest file). Returns how many files went.
   */
  prune(now: number, maxBytes: number, maxAgeMs: number): number;
}

const HOUR = 60 * 60_000;
const FILE = /^(\d{4}-\d{2}-\d{2}T\d{2})\.jsonl$/;

/** The UTC hour a time falls in, as its file's name. */
export const hourFile = (at: number): string => `${new Date(at).toISOString().slice(0, 13)}.jsonl`;
const hourOf = (name: string): number => Date.parse(`${FILE.exec(name)![1]}:00:00Z`);

/**
 * Samples as JSON lines, one file per UTC hour, in a folder only you can read (mode 0700, files
 * 0600). Hour files keep pruning cheap: whole files go, oldest first.
 */
export function createDiagnosticsStore(dir: string): DiagnosticsStore {
  const ensure = () => {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    chmodSync(dir, 0o700);
  };
  const files = (): string[] => {
    try {
      return readdirSync(dir)
        .filter((f) => FILE.test(f))
        .sort();
    } catch {
      return [];
    }
  };
  const sizeOf = (f: string) => {
    try {
      return statSync(join(dir, f)).size;
    } catch {
      return 0;
    }
  };

  return {
    dir,
    append(records, now) {
      if (!records.length) return 0;
      ensure();
      const text = records.map((r) => JSON.stringify(r)).join('\n') + '\n';
      const file = join(dir, hourFile(now));
      appendFileSync(file, text, { mode: 0o600 });
      return Buffer.byteLength(text);
    },
    read(from, to, limit = 20_000) {
      const out: DiagnosticsRecord[] = [];
      for (const f of files()) {
        const start = hourOf(f);
        if (start + HOUR <= from || start > to) continue;
        let text: string;
        try {
          text = readFileSync(join(dir, f), 'utf8');
        } catch {
          continue;
        }
        for (const line of text.split('\n')) {
          if (!line) continue;
          try {
            const r = JSON.parse(line) as DiagnosticsRecord;
            if (typeof r.at === 'number' && r.at >= from && r.at <= to) out.push(r);
          } catch {
            // A line cut short by a crash: skipped.
          }
        }
      }
      out.sort((a, b) => a.at - b.at);
      return out.length > limit ? out.slice(out.length - limit) : out;
    },
    usage() {
      const list = files();
      let bytes = 0;
      for (const f of list) bytes += sizeOf(f);
      return {
        bytes,
        files: list.length,
        oldestAt: list.length ? hourOf(list[0]!) : null,
        newestAt: list.length ? hourOf(list.at(-1)!) + HOUR - 1 : null,
      };
    },
    prune(now, maxBytes, maxAgeMs) {
      let removed = 0;
      const list = files();
      const keep: string[] = [];
      for (const f of list) {
        if (hourOf(f) + HOUR < now - maxAgeMs) {
          rmSync(join(dir, f), { force: true });
          removed++;
        } else keep.push(f);
      }
      let total = keep.reduce((n, f) => n + sizeOf(f), 0);
      while (total > maxBytes && keep.length > 1) {
        const f = keep.shift()!;
        total -= sizeOf(f);
        rmSync(join(dir, f), { force: true });
        removed++;
      }
      return removed;
    },
  };
}
