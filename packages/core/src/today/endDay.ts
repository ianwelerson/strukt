/**
 * End the day (D36.19): close spaces, see what waits in the Outbox, pick tomorrow's first item.
 * A card, never a modal. It works fully offline: nothing here leaves the Mac, and anything that
 * would waits in the Outbox.
 */
import { z } from 'zod';
import type { TodayItem } from './items';

export const EndDayInput = z
  .object({
    spaces: z
      .array(
        z
          .object({ spaceId: z.string().min(1).max(64), action: z.enum(['keep', 'pause', 'archive']) })
          .strict(),
      )
      .max(200)
      .default([]),
    next: z.string().min(1).max(600).nullable().optional(),
  })
  .strict();

export interface EndDaySpace {
  spaceId: string;
  title: string;
  status: string;
  /** What End the day suggests: finished work is archived, running work is kept. */
  suggested: 'keep' | 'pause' | 'archive';
}

export interface EndDaySheet {
  spaces: EndDaySpace[];
  outbox: { id: string; title: string }[];
  candidates: { ref: string; title: string }[];
  standup: string;
  travel: boolean;
}

/** What the sheet offers for each open space. */
export function suggestFor(status: string, merged: boolean): EndDaySpace['suggested'] {
  if (merged || status === 'done') return 'archive';
  if (status === 'working') return 'keep';
  if (status === 'waiting' || status === 'ready' || status === 'in_review') return 'pause';
  return 'keep';
}

export function endDaySheet(input: {
  spaces: readonly { id: string; title: string; status: string; merged: boolean }[];
  outbox: readonly { id: string; title: string }[];
  items: readonly TodayItem[];
  standup: string;
  travel: boolean;
}): EndDaySheet {
  return {
    spaces: input.spaces
      .filter((s) => !['archived', 'new'].includes(s.status))
      .map((s) => ({
        spaceId: s.id,
        title: s.title,
        status: s.status,
        suggested: suggestFor(s.status, s.merged),
      })),
    outbox: input.outbox.slice(0, 50),
    candidates: input.items.slice(0, 10).map((i) => ({ ref: i.key, title: i.title })),
    standup: input.standup,
    travel: input.travel,
  };
}
