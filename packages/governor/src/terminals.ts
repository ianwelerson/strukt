import type { UsageSample } from './accounting';
import type { Level } from './levels';

/**
 * Heavy terminals (ADR 0053): a space's terminals and what runs in them (a dev server, a watcher)
 * keep running for hours after you leave the space. The governor never pauses them, so it says
 * so instead: a space whose terminals use more than a share of this Mac's memory is marked, with
 * what runs there. Read from the governor's own samples, nothing else is measured.
 */
export interface TerminalWarnSettings {
  /** Warn at all. */
  on: boolean;
  /** A space's terminals are heavy from this share of the Mac's memory (0.1 is 10%). */
  share: number;
  /** The share while memory is tight or worse: lower, so a forgotten terminal shows sooner. */
  tightShare: number;
}

export const DEFAULT_TERMINAL_WARN: TerminalWarnSettings = { on: true, share: 0.1, tightShare: 0.04 };

/** Never warn below this, whatever the share says (a small Mac, a low share). */
export const TERMINAL_WARN_FLOOR_BYTES = 256 * 1024 * 1024;
/** A space stays marked until its terminals drop below this part of the limit. */
export const TERMINAL_WARN_LEAVE = 0.8;
/** Samples in a row over (or under) the line before the mark comes (or goes). */
export const TERMINAL_WARN_SAMPLES = 2;
/** The heaviest processes listed for a marked space. */
const LISTED = 5;

export interface HeavyTerminals {
  spaceId: string;
  /** Everything the space's terminals run, in bytes. */
  bytes: number;
  /** The line it crossed, in bytes. */
  limit: number;
  /** When it was first marked. */
  since: number;
  /** The heaviest processes, heaviest first. */
  processes: { pid: number; name: string; command: string; bytes: number }[];
}

/** The line for a space's terminals now, in bytes. */
export function terminalLimit(total: number, level: Level, s: TerminalWarnSettings): number {
  const share = level === 'ok' ? s.share : Math.min(s.share, s.tightShare);
  return Math.max(TERMINAL_WARN_FLOOR_BYTES, Math.round(total * share));
}

interface Track {
  over: number;
  under: number;
  since: number | null;
}

/**
 * Marks spaces whose terminals use too much memory. A space is marked after two samples in a
 * row over the line and stays marked until two samples in a row below 80% of it, so a dev server
 * that swings around the line doesn't make the mark come and go.
 */
export class TerminalWatch {
  private tracks = new Map<string, Track>();
  private marked: HeavyTerminals[] = [];

  /** Returns the spaces that just became heavy. */
  update(
    usage: UsageSample,
    memory: { total: number; level: Level },
    settings: TerminalWarnSettings,
  ): HeavyTerminals[] {
    if (!settings.on || memory.total <= 0) {
      this.tracks.clear();
      this.marked = [];
      return [];
    }
    const limit = terminalLimit(memory.total, memory.level, settings);
    const bySpace = new Map<string, UsageSample['groups']>();
    for (const g of usage.groups) {
      if (g.kind !== 'terminal' || !g.spaceId) continue;
      bySpace.set(g.spaceId, [...(bySpace.get(g.spaceId) ?? []), g]);
    }
    const next = new Map<string, Track>();
    const marked: HeavyTerminals[] = [];
    const fresh: HeavyTerminals[] = [];
    for (const [spaceId, groups] of bySpace) {
      const bytes = groups.reduce((n, g) => n + g.bytes, 0);
      const t = this.tracks.get(spaceId) ?? { over: 0, under: 0, since: null };
      let justMarked = false;
      if (t.since === null) {
        t.over = bytes >= limit ? t.over + 1 : 0;
        if (t.over >= TERMINAL_WARN_SAMPLES) {
          t.since = usage.at;
          t.over = 0;
          t.under = 0;
          justMarked = true;
        }
      } else {
        t.under = bytes < limit * TERMINAL_WARN_LEAVE ? t.under + 1 : 0;
        if (t.under >= TERMINAL_WARN_SAMPLES) {
          t.since = null;
          t.over = 0;
        }
      }
      next.set(spaceId, t);
      if (t.since === null) continue;
      const entry: HeavyTerminals = {
        spaceId,
        bytes,
        limit,
        since: t.since,
        processes: groups
          .flatMap((g) => g.processes)
          .sort((a, b) => b.bytes - a.bytes)
          .slice(0, LISTED)
          .map((p) => ({ pid: p.pid, name: p.name, command: p.command, bytes: p.bytes })),
      };
      marked.push(entry);
      if (justMarked) fresh.push(entry);
    }
    // A space whose terminals are gone is no longer marked.
    this.tracks = next;
    this.marked = marked.sort((a, b) => b.bytes - a.bytes);
    return fresh;
  }

  current(): HeavyTerminals[] {
    return this.marked;
  }
}
