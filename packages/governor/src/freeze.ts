import { DEFAULT_THRESHOLDS, levelOf, type Level, type Reading, type Thresholds } from './levels';

/** A group of processes the governor may act on (a test run, a dev server, a build). */
export interface ProcessGroup {
  id: string;
  bytes: number;
  /** The agent, MCP servers, REH, Strukt itself, your terminal and Run panel: never touched. */
  protected: boolean;
  /** A priority space's group (ADR 0038): paused only when no other group is big enough. */
  priority?: boolean;
}

/** The smallest group worth pausing, by default (Settings › Memory changes it). */
export const FREEZE_MIN_BYTES = 150 * 1024 * 1024;
export const FREEZE_EVERY_MS = 3_000;
export const KILL_AFTER_MS = 20_000;
export const RESUME_AFTER_MS = 10_000;

export type Action =
  { kind: 'freeze'; group: string } | { kind: 'kill'; group: string } | { kind: 'resume'; group: string };

interface Frozen {
  since: number;
}

/**
 * Step 5 of the governor: freeze the heaviest unprotected group every 3 s while memory is
 * critical or worse (a priority space's groups last), kill frozen groups after 20 s of continued emergency, and resume everything
 * after 10 s of OK.
 */
export class FreezeController {
  private frozen = new Map<string, Frozen>();
  private lastFreezeAt = -Infinity;
  private emergencySince?: number;
  private okSince?: number;

  constructor(
    private readonly thresholds: Thresholds = DEFAULT_THRESHOLDS,
    /** Groups smaller than this are never paused: freezing them frees too little. */
    private readonly minBytes: number = FREEZE_MIN_BYTES,
  ) {}

  get frozenIds(): string[] {
    return [...this.frozen.keys()];
  }

  /** Takes over a group frozen earlier (new thresholds mean a new controller). */
  track(id: string, since: number): void {
    this.frozen.set(id, { since });
  }

  /** A frozen group that went away (its processes ended) is no longer tracked. */
  forget(id: string): void {
    this.frozen.delete(id);
  }

  step(
    now: number,
    reading: Reading,
    groups: readonly ProcessGroup[],
    /** The governor's level (with hysteresis). Without it, the level of `reading` alone. */
    current?: Level,
  ): { level: Level; actions: Action[] } {
    // Freezing follows the governor's level. Resuming has its own 10 s wait on the reading
    // itself, so a group frozen at critical isn't kept stopped by the margin to leave tight.
    const raw = levelOf(reading, this.thresholds);
    const level = current ?? raw;
    const actions: Action[] = [];

    if (level === 'emergency' || level === 'critical') {
      this.okSince = undefined;
      if (level === 'emergency') this.emergencySince ??= now;
      else this.emergencySince = undefined;
      if (now - this.lastFreezeAt >= FREEZE_EVERY_MS) {
        const target = groups
          .filter((g) => !g.protected && g.bytes >= this.minBytes && !this.frozen.has(g.id))
          .sort((a, b) => Number(a.priority ?? false) - Number(b.priority ?? false) || b.bytes - a.bytes)[0];
        if (target) {
          this.frozen.set(target.id, { since: now });
          this.lastFreezeAt = now;
          actions.push({ kind: 'freeze', group: target.id });
        }
      }
      if (this.emergencySince !== undefined && now - this.emergencySince >= KILL_AFTER_MS) {
        for (const [id, f] of this.frozen) {
          if (now - f.since >= KILL_AFTER_MS) {
            this.frozen.delete(id);
            actions.push({ kind: 'kill', group: id });
          }
        }
      }
      return { level, actions };
    }

    this.emergencySince = undefined;
    if (raw === 'ok') {
      this.okSince ??= now;
      if (now - this.okSince >= RESUME_AFTER_MS && this.frozen.size) {
        for (const id of this.frozen.keys()) actions.push({ kind: 'resume', group: id });
        this.frozen.clear();
      }
    } else {
      this.okSince = undefined;
    }
    return { level, actions };
  }
}
