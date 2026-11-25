/**
 * The shell's counts, each from one place. The sidebar, the status bar, the title bar's
 * switcher, Home's Overview, Activity and Work all read these, so a number never disagrees
 * with itself across the window.
 *
 * - Needs you: spaces asking for you (open Inbox cards, or a turn that ended asking), from
 *   the workspace store.
 * - Spaces by state: working (and setting up), needs you, in review (a closed PR needs you).
 * - Work slots: the governor's status.
 * - Queued: the queued items in the workspace store.
 */
import { useShallow } from 'zustand/react/shallow';
import { useGovernor, type GovernorStatus } from './governor';
import { needsYouOf, prClosed, useWorkspace, type QueuedItem } from './workspace';
import type { Space } from './sample';

export interface NeedsYouCount {
  /** Spaces that need you: the number shown everywhere. */
  spaces: number;
  /** Open Inbox cards across those spaces (one per space that asks without a card). */
  cards: number;
}

/** Spaces needing you, and the cards they hold. */
export function needsYouCount(spaces: Space[], needsYou: Record<string, number>): NeedsYouCount {
  let n = 0;
  let cards = 0;
  for (const s of spaces) {
    const c = needsYouOf(s, needsYou);
    if (c > 0) {
      n += 1;
      cards += c;
    }
  }
  return { spaces: n, cards };
}

export interface StateCounts {
  working: number;
  /** Of `working`, the spaces still setting up. */
  settingUp: number;
  needsYou: number;
  inReview: number;
}

/** Spaces by state, as the status bar and Home show them. */
export function stateCounts(spaces: Space[], needsYou: Record<string, number>): StateCounts {
  return {
    working: spaces.filter((s) => s.status === 'working' || s.status === 'setup').length,
    settingUp: spaces.filter((s) => s.status === 'setup').length,
    needsYou: needsYouCount(spaces, needsYou).spaces,
    // A closed PR waits on you, so it counts under Needs you, not In review.
    inReview: spaces.filter((s) => s.status === 'review' && !prClosed(s)).length,
  };
}

/** Spaces still open: everything but done ones. */
export const openSpaces = (spaces: Space[]) => spaces.filter((s) => s.status !== 'done').length;

export type SlotCount = Pick<GovernorStatus['slots'], 'used' | 'capacity' | 'mode' | 'queuePaused'> & {
  /** Pace work by memory (ADR 0038): off, only the slots set the pace. */
  pacing: boolean;
};

/** "Work slots 3/5, pacing off": the status bar's words for the slots. */
export function slotsText(slots: SlotCount): string {
  return [
    `Work slots ${slots.used}/${slots.capacity}`,
    ...(slots.queuePaused ? ['queue paused'] : []),
    ...(slots.pacing ? [] : ['pacing off']),
  ].join(', ');
}

/** "2 cards in 1 space": what the Needs you number counts. */
export function describeNeeds({ spaces, cards }: NeedsYouCount): string {
  if (!spaces) return 'Nothing waits on you';
  const sp = `${spaces} ${spaces === 1 ? 'space' : 'spaces'}`;
  return cards > spaces ? `${cards} cards in ${sp}` : sp;
}

/** Needs you, from the workspace store. */
export const useNeedsYou = (): NeedsYouCount =>
  useWorkspace(useShallow((s) => needsYouCount(s.spaces, s.needsYou)));

/** Spaces by state, from the workspace store. */
export const useStateCounts = (): StateCounts =>
  useWorkspace(useShallow((s) => stateCounts(s.spaces, s.needsYou)));

/** Work slots, from the governor. */
export const useSlots = (): SlotCount =>
  useGovernor(
    useShallow((g) => ({
      used: g.status.slots.used,
      capacity: g.status.slots.capacity,
      mode: g.status.slots.mode,
      queuePaused: g.status.slots.queuePaused,
      pacing: g.status.pacing !== false,
    })),
  );

/** Queued: the queued items, or null until the engine answers. */
export const useQueuedItems = (): QueuedItem[] | null => useWorkspace((s) => s.queue);

/** How many wait in the queue, or null until the engine answers. */
export const useQueued = (): number | null => useWorkspace((s) => s.queue?.length ?? null);
