/**
 * The morning brief and the batched digests (D12.4). Both are written from the event log,
 * without a model: what finished, what waits on you, what went wrong, and memory trouble.
 * A digest batches everything since the last one into one Home message instead of a stream
 * of notifications.
 */
import type { Core } from '@strukt/core';
import type { NeedsYou } from './snapshot';
import { DIGEST_EVENTS, summarize, type Digest } from '@strukt/core';

export { DIGEST_EVENTS, summarize, type Digest };

/** What happened after `afterSeq`. */
export function digestSince(core: Core, afterSeq: number, needs?: NeedsYou): Digest {
  const events = core.events.list({ after: afterSeq, types: DIGEST_EVENTS, limit: 2000 });
  const titles = new Map(core.spaces.list({ includeArchived: true }).map((s) => [s.id, s.title]));
  const untilSeq = Math.max(afterSeq, core.events.lastSeq());
  return { ...summarize(events, (id) => titles.get(id) ?? null, needs), untilSeq };
}

/** "09:00" today, as a time. */
export function todayAt(hhmmText: string, now: number): number {
  const [h, m] = hhmmText.split(':').map(Number);
  const d = new Date(now);
  d.setHours(h ?? 9, m ?? 0, 0, 0);
  return d.getTime();
}
