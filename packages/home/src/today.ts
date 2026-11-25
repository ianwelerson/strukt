/**
 * Spaces today (Home's Overview): for each open space, what it did since the start of the day,
 * as stretches of working, waiting on you, in review and paused for memory. Read from the event
 * log: a space's status changes, and the governor freezing and resuming it.
 */
import type { Core } from '@strukt/core';
import type { EventRow } from '@strukt/db';

/** What a stretch of the day shows. Anything else (setting up, done) leaves a gap. */
export type DayKind = 'run' | 'ask' | 'rev' | 'pause';

export interface DayStretch {
  kind: DayKind;
  from: number;
  to: number;
}

export interface SpaceDay {
  spaceId: string;
  stretches: DayStretch[];
}

export interface SpacesToday {
  /** The start of today, local time. */
  from: number;
  /** Now. */
  to: number;
  spaces: SpaceDay[];
}

/** Event types the lanes read. */
export const TODAY_EVENTS = ['space.status_changed', 'governor.froze', 'governor.resumed'] as const;

/** How many of today's events it reads at most, newest first. Enough for a busy day. */
const TODAY_EVENT_LIMIT = 5000;

const KIND: Record<string, DayKind | undefined> = {
  working: 'run',
  waiting: 'ask',
  ready: 'ask',
  in_review: 'rev',
  paused: 'pause',
};

/** The start of the local day `at` falls in. */
export function startOfDay(at: number): number {
  const d = new Date(at);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/**
 * Builds the stretches of one space from its own events of today (oldest first), its status at
 * the start of its day, and when its day starts (the day's start, or when it was made).
 */
export function stretchesOf(
  events: readonly Pick<EventRow, 'type' | 'at' | 'data'>[],
  startStatus: string,
  from: number,
  to: number,
): DayStretch[] {
  const out: DayStretch[] = [];
  let status = startStatus;
  let since = from;
  // A freeze lays a paused stretch over whatever the status says.
  let frozenSince: number | null = null;
  const close = (until: number) => {
    const kind = frozenSince !== null ? 'pause' : KIND[status];
    if (kind && until > since) {
      const last = out[out.length - 1];
      if (last && last.kind === kind && last.to === since) last.to = until;
      else out.push({ kind, from: since, to: until });
    }
    since = until;
  };
  for (const e of events) {
    const at = Math.min(Math.max(e.at, from), to);
    if (e.type === 'space.status_changed') {
      close(at);
      status = String((e.data as { to?: unknown }).to ?? status);
    } else if (e.type === 'governor.froze' && frozenSince === null) {
      close(at);
      frozenSince = at;
    } else if (e.type === 'governor.resumed' && frozenSince !== null) {
      close(at);
      frozenSince = null;
    }
  }
  close(to);
  return out;
}

/** Every open space's day so far, in the order the spaces come. */
export function spacesToday(core: Core, now: number): SpacesToday {
  const from = startOfDay(now);
  const open = core.spaces.list({}).filter((s) => s.status !== 'archived' && s.status !== 'done');
  const ids = new Set(open.map((s) => s.id));
  const bySpace = new Map<string, EventRow[]>();
  for (const e of core.events.list({ types: TODAY_EVENTS, newest: true, limit: TODAY_EVENT_LIMIT })) {
    if (e.at < from) break;
    if (!e.subjectId || !ids.has(e.subjectId)) continue;
    const list = bySpace.get(e.subjectId) ?? [];
    list.push(e);
    bySpace.set(e.subjectId, list);
  }
  return {
    from,
    to: now,
    spaces: open.map((s) => {
      const events = (bySpace.get(s.id) ?? []).reverse();
      const first = events.find((e) => e.type === 'space.status_changed');
      // Its status when the day (or the space) began: what its first change today moved away from.
      const startStatus = first ? String((first.data as { from?: unknown }).from ?? s.status) : s.status;
      const start = Math.max(from, s.createdAt);
      return { spaceId: s.id, stretches: stretchesOf(events, startStatus, start, now) };
    }),
  };
}
