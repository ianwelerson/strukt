import type { EventRow } from '@strukt/db';
import { describe, expect, it } from 'vitest';
import { summarize } from '../src/digest';

let seq = 0;
const ev = (type: string, spaceId: string, data: EventRow['data'] = {}): EventRow => ({
  seq: ++seq,
  at: Date.now(),
  type,
  subjectType: 'space',
  subjectId: spaceId,
  data,
});

const titles: Record<string, string> = {
  a: 'Rate-limit the waitlist',
  b: 'Yearly price',
  c: 'Board filters',
};
const titleOf = (id: string) => titles[id] ?? null;

describe('summarize', () => {
  it('names a space that opened a PR once, not again as started', () => {
    const events = [
      ev('space.created', 'a'),
      ev('space.created', 'b'),
      ev('space.created', 'c'),
      ev('pr.opened', 'a'),
      ev('pr.opened', 'b'),
    ];
    const { text } = summarize(events, titleOf);
    expect(text).toBe(
      'Draft PRs opened for "Rate-limit the waitlist" and "Yearly price". A new space started: "Board filters".',
    );
  });

  it('writes one sentence per part, never with semicolons', () => {
    const events = [
      ev('space.status_changed', 'a', { to: 'in_review' }),
      ev('space.status_changed', 'b', { to: 'done' }),
      ev('governor.froze', 'c'),
    ];
    const { text } = summarize(events, titleOf);
    expect(text).not.toContain(';');
    expect(text).toBe(
      '"Rate-limit the waitlist" is done and waiting for your review. "Yearly price" finished. A heavy process was paused.',
    );
  });

  it('says nothing when nothing happened', () => {
    expect(summarize([], titleOf).text).toBeNull();
  });
});
