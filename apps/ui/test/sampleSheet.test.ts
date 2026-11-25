/**
 * The browser preview's sample data matches the design's one sample sheet: the same day of
 * AI spend, the same the queue and the same three reviews everywhere.
 */
import { describe, expect, it } from 'vitest';
import { useActivity } from '../src/data/activity';
import { SAMPLE_QUEUE, SPACES } from '../src/data/sample';
import { SAMPLE_OVERVIEW } from '../src/home/sample';
import { SAMPLE_BOARD } from '../src/work/useWork';

const usd = (n: number) => Math.round(n * 100) / 100;

describe('the sample sheet', () => {
  it('spends $33.44 today, with api over 3 spaces', () => {
    const today = useActivity.getState().today;
    expect(usd(today.costUsd)).toBe(33.44);
    const api = today.tree.projects.find((p) => p.projectId === 'api')!;
    expect(api.spaces.items).toHaveLength(3);
    expect(usd(api.costUsd)).toBe(14.2);
    const space = (id: string) =>
      today.tree.projects.flatMap((p) => p.spaces.items).find((s) => s.spaceId === id)!;
    expect(usd(space('governor').costUsd)).toBe(0.7);
    expect(usd(space('limits').costUsd)).toBe(3.4);
    expect(usd(today.tree.home.costUsd)).toBe(3.1);
    expect(usd(today.tree.review.costUsd)).toBe(1.74);
    expect(usd(today.tree.strukt.costUsd)).toBe(0.4);
  });

  it('keeps started spaces out of the queue', () => {
    expect(SAMPLE_QUEUE.map((q) => q.title)).toEqual([
      'Rate-limit the login endpoint',
      'Changelog page for 0.9',
    ]);
    for (const id of ['limits', 'export', 'invite', 'skills']) {
      expect(SPACES.some((s) => s.id === id)).toBe(true);
      const cards = SAMPLE_BOARD.cards.filter((c) => c.spaceId === id);
      expect(cards.map((c) => c.column)).toEqual(['progress']);
    }
  });

  it('shows the same 3 reviews on Home as in Code Review', () => {
    expect(SAMPLE_OVERVIEW.needsYou.reviews.map((r) => r.number)).toEqual([91, 93, 90]);
  });
});
