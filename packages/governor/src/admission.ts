import { DEFAULT_THRESHOLDS, levelOf, type Level, type Reading, type Thresholds } from './levels';
import {
  autoMayAdd,
  fitsSlots,
  slotCapacity,
  slotCost,
  slotsUsed,
  type RunningWork,
  type SlotCheck,
  type SlotSettings,
} from './slots';

export const COOLDOWN_MS = 40_000;

export interface AdmissionInput {
  now: number;
  lastStartAt?: number;
  setupRunning: boolean;
  anyFrozen: boolean;
  reading: Reading;
  thresholds?: Thresholds;
  slots: SlotSettings;
  work: readonly RunningWork[];
  item: { projectId: string; estimate?: number; continuing?: boolean };
  /** Pace work by memory (ADR 0038). Off, only the slots count. Default on. */
  pacing?: boolean;
  /** Spaces waiting for a slot: they go before the queue. */
  waiting?: { priority: boolean }[];
  /** The governor's level (with hysteresis). Without it, the level of `reading` alone. */
  level?: Level;
}

export type Admission =
  | { admit: true }
  | {
      admit: false;
      reason: string;
      level: Level;
      /** Only the item's project is at its limit: the queue may start another project's item. */
      projectFull?: true;
    };

/**
 * The admission check for queued work: one start per cooldown, one setup at a time, slots, and
 * enough free memory. Continuing work needs only one slot and an OK reading. With pacing off
 * (ADR 0038) only the slots count, and spaces waiting for a slot go first.
 */
export function admit(input: AdmissionInput): Admission {
  const t = input.thresholds ?? DEFAULT_THRESHOLDS;
  const level = input.level ?? levelOf(input.reading, t);
  const no = (reason: string): Admission => ({ admit: false, reason, level });
  const noSlot = (slot: SlotCheck): Admission =>
    slot.projectFull ? { admit: false, reason: slot.reason!, level, projectFull: true } : no(slot.reason!);
  const waiting = input.waiting ?? [];
  if (input.pacing === false) {
    // Slots only: the spaces waiting for a slot are ahead of the queue.
    const free = slotCapacity(input.slots) - slotsUsed(input.work) - waiting.length;
    if (waiting.length && free < (input.item.continuing ? 1 : slotCost(input.item.estimate)))
      return no(
        waiting.some((w) => w.priority)
          ? 'A priority space is waiting for a slot'
          : 'A space is waiting for a slot',
      );
    const item = input.item.continuing ? { projectId: input.item.projectId, estimate: 0 } : input.item;
    const slot = fitsSlots(input.slots, input.work, item);
    return slot.fits ? { admit: true } : noSlot(slot);
  }
  if (level !== 'ok') return no(`Memory is ${level}`);
  if (input.item.continuing) {
    const slot = fitsSlots(input.slots, input.work, { projectId: input.item.projectId, estimate: 0 });
    return slot.fits ? { admit: true } : noSlot(slot);
  }
  if (input.lastStartAt !== undefined && input.now - input.lastStartAt < COOLDOWN_MS)
    return no('Waiting for the last start to settle');
  if (input.setupRunning) return no('Another space is setting up');
  if (input.slots.mode === 'auto' && !autoMayAdd(level, input.anyFrozen)) return no('Something is frozen');
  if (input.reading.free < t.startAt) return no(`Needs ${Math.round(t.startAt * 100)}% free memory`);
  const slot = fitsSlots(input.slots, input.work, input.item);
  return slot.fits ? { admit: true } : noSlot(slot);
}

export interface ManualStart {
  /** Always true: a space you start yourself is never held back. */
  start: true;
  note?: string;
  /** What the governor does to make room. */
  makeRoom: Array<'sleep-idle-editors' | 'hold-queued-starts'>;
  offerQueueInstead: boolean;
}

export function manualStart(
  reading: Reading,
  t: Thresholds = DEFAULT_THRESHOLDS,
  /** Pace work by memory (ADR 0038): off, nothing is made room for. */
  pacing = true,
  /** The governor's level (with hysteresis). Without it, the level of `reading` alone. */
  current?: Level,
): ManualStart {
  const level = current ?? levelOf(reading, t);
  if (level === 'ok' || !pacing) return { start: true, makeRoom: [], offerQueueInstead: false };
  return {
    start: true,
    note: `Memory is ${level}. It still starts now, and Strukt makes room by pausing idle editors.`,
    makeRoom: ['sleep-idle-editors', 'hold-queued-starts'],
    offerQueueInstead: true,
  };
}
