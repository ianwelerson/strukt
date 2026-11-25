/**
 * The morning brief and the batched digests (D12.4). Both are written from the event log,
 * without a model: what finished, what waits on you, what went wrong, and memory trouble.
 * A digest batches everything since the last one into one Home message instead of a stream
 * of notifications.
 */
import type { Core } from '@strukt/core';
import type { EventRow, Json } from '@strukt/db';
import type { NeedsYou } from './snapshot';

/** Event types a brief or digest reads. */
export const DIGEST_EVENTS = [
  'space.created',
  'space.status_changed',
  'queue.item_started',
  'queue.item_failed',
  'pr.opened',
  'pr.marked_ready',
  'review.finished',
  'governor.level_changed',
  'governor.froze',
  'governor.killed',
  'space.first_prompt_failed',
] as const;

export interface Digest {
  /** One paragraph in plain words, or null when nothing worth telling happened. */
  text: string | null;
  /** Spaces to show as rows under it. */
  spaceIds: string[];
  /** The last event it covered. */
  untilSeq: number;
}

const list = (items: string[]) =>
  items.length <= 1 ? (items[0] ?? '') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;

const quoted = (titles: string[]) => list(titles.map((t) => `"${t}"`));

/** A time of day as the app writes it everywhere else ("10:24 PM"). */
const hhmm = (at: number) => new Date(at).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });

/** Reads what happened in these events into one short paragraph. */
export function summarize(
  events: readonly EventRow[],
  titleOf: (spaceId: string) => string | null,
  needs?: NeedsYou,
): Omit<Digest, 'untilSeq'> {
  const toReview = new Set<string>();
  const done = new Set<string>();
  const failed: string[] = [];
  const created = new Set<string>();
  const prs = new Set<string>();
  let tight: number | null = null;
  let tightCount = 0;
  let froze = 0;
  let killed = 0;
  for (const e of events) {
    const id = e.subjectId ?? (typeof e.data.spaceId === 'string' ? e.data.spaceId : null);
    const to = e.data.to as Json;
    if (e.type === 'space.status_changed' && id) {
      if (to === 'in_review') toReview.add(id);
      if (to === 'done') done.add(id);
    } else if (e.type === 'space.created' && id) created.add(id);
    else if (e.type === 'pr.opened' && id) prs.add(id);
    else if (e.type === 'queue.item_failed') failed.push(String(e.data.title ?? 'A queued item'));
    else if (e.type === 'space.first_prompt_failed' && id) failed.push(titleOf(id) ?? 'A space');
    else if (
      e.type === 'governor.level_changed' &&
      (to === 'tight' || to === 'critical' || to === 'emergency')
    ) {
      tightCount++;
      tight ??= e.at;
    } else if (e.type === 'governor.froze') froze++;
    else if (e.type === 'governor.killed') killed++;
  }
  const named = (ids: Set<string>) => [...ids].map((i) => titleOf(i)).filter((t): t is string => Boolean(t));
  const parts: string[] = [];
  const reviewTitles = named(toReview);
  if (reviewTitles.length)
    parts.push(
      `${quoted(reviewTitles)} ${reviewTitles.length === 1 ? 'is' : 'are'} done and waiting for your review`,
    );
  const doneTitles = named(done);
  if (doneTitles.length) parts.push(`${quoted(doneTitles)} finished`);
  const prTitles = named(prs);
  if (prTitles.length) parts.push(`draft PRs opened for ${quoted(prTitles)}`);
  // A space shows once: one that opened a PR, finished or waits for review is not also "started".
  const told = new Set([...reviewTitles, ...doneTitles, ...prTitles]);
  const createdTitles = named(created).filter((t) => !told.has(t));
  // Lead with the words, not a quoted title, so a sentence after another still reads as one.
  if (createdTitles.length)
    parts.push(
      `${createdTitles.length === 1 ? 'a new space started' : `${createdTitles.length} new spaces started`}: ${quoted(createdTitles)}`,
    );
  if (failed.length) parts.push(`could not start: ${quoted(failed)}`);
  const questions = needs?.inbox ?? [];
  if (questions.length) {
    const where = [...new Set(questions.map((q) => q.space).filter((s): s is string => Boolean(s)))];
    parts.push(
      `${questions.length === 1 ? 'one card waits' : `${questions.length} cards wait`} on you${where.length ? ` in ${quoted(where)}` : ''}`,
    );
  }
  if (needs?.reviews.length)
    parts.push(
      `${needs.reviews.length === 1 ? 'one PR waits' : `${needs.reviews.length} PRs wait`} for your review`,
    );
  const memory: string[] = [];
  if (tight !== null)
    memory.push(
      `Memory got tight ${tightCount === 1 ? `once at ${hhmm(tight)}` : `${tightCount} times, first at ${hhmm(tight)}`}`,
    );
  if (froze) memory.push(`${froze === 1 ? 'a heavy process was' : `${froze} heavy processes were`} paused`);
  if (killed) memory.push(`${killed === 1 ? 'one was' : `${killed} were`} stopped`);
  if (!parts.length && !memory.length) return { text: null, spaceIds: [] };
  // One sentence per part, each starting with a capital (copy never uses semicolons).
  const sentence = (p: string) => `${p[0]!.toUpperCase()}${p.slice(1)}.`;
  let text = parts.map(sentence).join(' ');
  if (memory.length) text += `${text ? ' ' : ''}${sentence(memory.join(', and '))}`;
  const spaceIds = [
    ...new Set([
      ...questions.map((q) => q.spaceId).filter((s): s is string => Boolean(s)),
      ...toReview,
      ...done,
      ...created,
    ]),
  ].filter((id) => titleOf(id));
  return { text, spaceIds: spaceIds.slice(0, 6) };
}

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
