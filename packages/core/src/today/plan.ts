/**
 * The day plan (D36.4). Items that need you go into free blocks in their order, and before a
 * meeting of 30 min or more the next queued items are set to start, so agents work while you are
 * away, with a block after it to review what they made. A fifth of free time stays free, and
 * nothing is planned outside work hours. A plan starts nothing until you approve it.
 */
import { isBusy, type CalendarEvent } from '@strukt/providers';
import { createHash } from 'node:crypto';
import { freeBlocks, freeMinutes, type FreeBlock } from './blocks';
import type { TodaySettings } from './config';
import type { TodayItem, TodayNeed } from './items';

export interface PlanEntry {
  /** Stable across rebuilds: `<kind>:<ref>`. */
  id: string;
  kind: 'attend' | 'start';
  /** A TodayItem key (attend) or a queue item id (start). */
  ref: string;
  title: string;
  at: number;
  minutes: number;
  reason: 'free_block' | 'before_meeting' | 'after_meeting';
  /** For a start: the meeting it runs during. */
  meetingUid?: string;
}

export type PlanStatus = 'proposed' | 'approved' | 'stale' | 'expired';

export interface DayPlan {
  /** Local YYYY-MM-DD. */
  date: string;
  status: PlanStatus;
  entries: PlanEntry[];
  /** A fingerprint of the busy events the plan was made from; a change makes it stale. */
  basedOn: string;
  approvedAt?: number;
}

/** Default lengths per need, in minutes. You can change any entry's. */
export const DEFAULT_MINUTES: Record<TodayNeed, number> = {
  answer: 10,
  start: 20,
  review: 30,
  fix: 45,
  read: 10,
};
/** The share of free time a plan leaves unplanned. */
export const KEEP_FREE = 0.2;
/** A meeting this long or longer gets agents started before it. */
export const LONG_MEETING_MIN = 30;
const REVIEW_PER_START = 15;
/** Starts before the same meeting go one minute apart. */
export const START_GAP_MS = 60_000;

export interface PlanInputs {
  date: string;
  zone: string;
  settings: Pick<
    TodaySettings,
    'workDays' | 'workStart' | 'workEnd' | 'minBlockMinutes' | 'bufferMinutes' | 'agentsBeforeMeetings'
  >;
  events: readonly CalendarEvent[];
  /** In Today's order. */
  items: readonly TodayItem[];
  /** Queued items that could start, in queue order. */
  queued: readonly { id: string; title: string }[];
  /** How many more agents the governor expects room for. */
  freeSlots: number;
  now: number;
  /** Lengths you changed, by entry ref. */
  lengths?: Readonly<Record<string, number>>;
}

/** A fingerprint of what the plan depends on in the calendar. */
export function calendarFingerprint(events: readonly CalendarEvent[]): string {
  const busy = events
    .filter(isBusy)
    .map((e) => `${e.uid}|${e.start}|${e.end}|${e.allDay ? 1 : 0}`)
    .sort();
  return createHash('sha256').update(busy.join('\n')).digest('hex').slice(0, 16);
}

/** Places entries in blocks, front to back, never past a block's end. */
class Packer {
  private cursors: { block: FreeBlock; at: number }[];
  constructor(blocks: readonly FreeBlock[]) {
    this.cursors = blocks.map((block) => ({ block, at: block.start }));
  }
  /** The first place `minutes` fits at or after `after`. */
  take(minutes: number, after = 0): number | undefined {
    const ms = minutes * 60_000;
    for (const c of this.cursors) {
      const at = Math.max(c.at, after);
      if (at + ms <= c.block.end) {
        c.at = at + ms;
        return at;
      }
    }
    return undefined;
  }
}

export function proposePlan(input: PlanInputs): DayPlan {
  const { date, zone, settings, events, now } = input;
  const blocks = freeBlocks(date, zone, events, settings, now);
  let budget = Math.floor(freeMinutes(blocks) * (1 - KEEP_FREE));
  const packer = new Packer(blocks);
  const entries: PlanEntry[] = [];
  const lengthOf = (ref: string, fallback: number) => {
    const v = input.lengths?.[ref];
    return v && v > 0 && v <= 480 ? Math.round(v) : fallback;
  };

  // Agents before long meetings.
  if (settings.agentsBeforeMeetings) {
    const buffer = settings.bufferMinutes * 60_000;
    let slots = Math.max(0, Math.floor(input.freeSlots));
    const queue = [...input.queued];
    const meetings = events
      .filter((e) => isBusy(e) && !e.allDay && e.start > now && e.end - e.start >= LONG_MEETING_MIN * 60_000)
      .sort((a, b) => a.start - b.start);
    // Only meetings inside work hours.
    const window = freeBlocks(date, zone, [], { ...settings, minBlockMinutes: 0 });
    for (const m of meetings) {
      if (!slots || !queue.length) break;
      if (!window.some((w) => m.start >= w.start && m.start < w.end)) continue;
      const startAt = Math.max(now, m.start - buffer);
      const started: string[] = [];
      while (slots > 0 && queue.length) {
        const q = queue.shift()!;
        slots--;
        // One minute apart, so the engine sees each one's memory before the next starts. None
        // later than the meeting itself.
        const at = Math.min(startAt + started.length * START_GAP_MS, Math.max(startAt, m.start));
        started.push(q.id);
        entries.push({
          id: `start:${q.id}`,
          kind: 'start',
          ref: q.id,
          title: q.title,
          at,
          minutes: Math.round((m.end - m.start) / 60_000),
          reason: 'before_meeting',
          meetingUid: m.uid,
        });
      }
      // A block after the meeting to review what they made.
      const minutes = Math.min(45, REVIEW_PER_START * started.length);
      if (started.length && minutes <= budget) {
        const at = packer.take(minutes, m.end);
        if (at !== undefined && at - m.end <= 60 * 60_000) {
          budget -= minutes;
          entries.push({
            id: `attend:review:${m.uid}`,
            kind: 'attend',
            ref: `review:${m.uid}`,
            title:
              started.length === 1
                ? 'Review what the agent made'
                : `Review what ${started.length} agents made`,
            at,
            minutes,
            reason: 'after_meeting',
            meetingUid: m.uid,
          });
        }
      }
    }
  }

  // Items that need you, in order.
  for (const item of input.items) {
    const minutes = lengthOf(item.key, DEFAULT_MINUTES[item.needs]);
    if (minutes > budget) continue;
    const at = packer.take(minutes);
    if (at === undefined) continue;
    budget -= minutes;
    entries.push({
      id: `attend:${item.key}`,
      kind: 'attend',
      ref: item.key,
      title: item.title,
      at,
      minutes,
      reason: 'free_block',
    });
  }

  entries.sort((a, b) => a.at - b.at || a.id.localeCompare(b.id));
  return { date, status: 'proposed', entries, basedOn: calendarFingerprint(events) };
}

/** A plan made from other calendar data is stale; one from yesterday has expired. */
export function planStatus(plan: DayPlan, today: string, events: readonly CalendarEvent[]): PlanStatus {
  if (plan.date < today) return 'expired';
  if (plan.status === 'expired') return 'expired';
  if (plan.basedOn !== calendarFingerprint(events)) return plan.status === 'proposed' ? 'proposed' : 'stale';
  return plan.status;
}

/** What changed between two plans, in words, for the stale card. */
export function planDifference(before: DayPlan, after: DayPlan): string[] {
  const was = new Map(before.entries.map((e) => [e.id, e]));
  const now = new Map(after.entries.map((e) => [e.id, e]));
  const out: string[] = [];
  for (const [id, e] of now) {
    const old = was.get(id);
    if (!old) out.push(`Adds ${e.title}`);
    else if (old.at !== e.at) out.push(`Moves ${e.title}`);
  }
  for (const [id, e] of was) if (!now.has(id)) out.push(`Drops ${e.title}`);
  return out.slice(0, 10);
}

/** Moves one entry, or changes its length. An approved start keeps its place unless you move it. */
export function changeEntry(plan: DayPlan, id: string, change: { at?: number; minutes?: number }): DayPlan {
  const entries = plan.entries.map((e) =>
    e.id === id
      ? {
          ...e,
          ...(change.at !== undefined ? { at: change.at } : {}),
          ...(change.minutes !== undefined
            ? { minutes: Math.max(5, Math.min(480, Math.round(change.minutes))) }
            : {}),
        }
      : e,
  );
  return { ...plan, entries: entries.sort((a, b) => a.at - b.at || a.id.localeCompare(b.id)) };
}

/** Drops entries whose item or queue item is gone. */
export function pruneEntries(
  plan: DayPlan,
  items: ReadonlySet<string>,
  queued: ReadonlySet<string>,
): DayPlan {
  const entries = plan.entries.filter((e) =>
    e.kind === 'start' ? queued.has(e.ref) : e.reason === 'after_meeting' || items.has(e.ref),
  );
  return entries.length === plan.entries.length ? plan : { ...plan, entries };
}
