import type { Level } from './levels';

export interface SlotSettings {
  mode: 'auto' | 'fixed';
  /** Auto mode's ceiling (default 4). */
  ceiling: number;
  /** Fixed mode's count (1 to 16). */
  fixed: number;
  /** Travel mode on a slow connection: one at a time. */
  lowBandwidth: boolean;
  /** Most spaces running at once per project. Above the app's capacity it counts as the capacity. */
  perProject?: Readonly<Record<string, number>>;
}

export const DEFAULT_SLOTS: SlotSettings = { mode: 'auto', ceiling: 4, fixed: 4, lowBandwidth: false };

export interface RunningWork {
  projectId: string;
  /** A big item (estimate 5+) uses two slots. */
  estimate?: number;
  /** Waiting on you or paused frees its slot. */
  state: 'running' | 'waiting' | 'paused';
}

export const slotCost = (estimate?: number) => ((estimate ?? 0) >= 5 ? 2 : 1);

export function slotCapacity(s: SlotSettings): number {
  if (s.lowBandwidth) return 1;
  return s.mode === 'fixed' ? Math.min(16, Math.max(1, s.fixed)) : Math.max(1, s.ceiling);
}

export function slotsUsed(work: readonly RunningWork[]): number {
  return work.filter((w) => w.state === 'running').reduce((n, w) => n + slotCost(w.estimate), 0);
}

export interface SlotCheck {
  fits: boolean;
  reason?: string;
  /** Only this item's project is full: other projects' work may still start. */
  projectFull?: true;
}

/** Whether one more item fits the slots, before memory is considered. */
export function fitsSlots(
  s: SlotSettings,
  work: readonly RunningWork[],
  item: { projectId: string; estimate?: number },
): SlotCheck {
  const free = slotCapacity(s) - slotsUsed(work);
  const cost = slotCost(item.estimate);
  if (cost > free)
    return { fits: false, reason: cost === 2 ? 'Needs two free slots' : 'All slots are in use' };
  // A project's cap above the app's limit reads as the app's limit.
  const saved = s.perProject?.[item.projectId];
  const cap = saved === undefined ? undefined : Math.min(saved, slotCapacity(s));
  if (cap !== undefined) {
    const inProject = work.filter((w) => w.state === 'running' && w.projectId === item.projectId).length;
    if (inProject >= cap)
      return { fits: false, reason: `This project runs at most ${cap} at once`, projectFull: true };
  }
  return { fits: true };
}

/** Auto mode adds work only while memory has room and nothing is frozen. */
export const autoMayAdd = (level: Level, anyFrozen: boolean) => level === 'ok' && !anyFrozen;

/** A space whose next turn waits for a free slot (pacing off, ADR 0038). */
export interface SlotWaiter {
  spaceId: string;
  /** Priority spaces go first. */
  priority: boolean;
  /** When it started waiting: the line is first come, first served after priority. */
  since: number;
}

/** The waiting line: priority spaces first, then by how long each has waited. */
export function slotLine<T extends SlotWaiter>(waiters: readonly T[]): T[] {
  return [...waiters].sort(
    (a, b) =>
      Number(b.priority) - Number(a.priority) || a.since - b.since || a.spaceId.localeCompare(b.spaceId),
  );
}

export type SlotTurn = { go: true } | { go: false; place: number; waiting: number; reason: string };

/**
 * Whether a space's turn may take a slot now, with pacing off. It may when its place in the line
 * is within the free slots and its project has room. Otherwise it waits, with its place counted
 * from the front of the line that can't go yet (1 is next).
 */
export function slotTurn(input: {
  slots: SlotSettings;
  /** Work of every other space. */
  others: readonly RunningWork[];
  /** Everyone waiting, in any order; the space itself is added at the back if missing. */
  waiters: readonly SlotWaiter[];
  space: { spaceId: string; projectId: string; priority: boolean; estimate?: number };
  now: number;
}): SlotTurn {
  const { space } = input;
  const line = slotLine(
    input.waiters.some((w) => w.spaceId === space.spaceId)
      ? input.waiters
      : [...input.waiters, { spaceId: space.spaceId, priority: space.priority, since: input.now }],
  );
  const index = line.findIndex((w) => w.spaceId === space.spaceId);
  const free = slotCapacity(input.slots) - slotsUsed(input.others);
  const ahead = line.slice(0, index).length;
  const fits = fitsSlots(input.slots, input.others, space);
  if (fits.fits && ahead < free) return { go: true };
  return {
    go: false,
    place: Math.max(1, index + 1 - Math.max(0, free)),
    waiting: line.length,
    reason: fits.reason ?? 'All slots are in use',
  };
}
