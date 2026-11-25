/**
 * Each sample space has its own conversation, changes, usage and timeline, and they agree with
 * the sample sheet: Activity's spend per space and the space's state.
 */
import { describe, expect, it } from 'vitest';
import { createSampleBridge } from '../src/ai/sample';
import type { Changes, Timeline } from '../src/ai/types';
import { useActivity } from '../src/data/activity';
import { SPACES } from '../src/data/sample';

const usd = (n: number) => Math.round(n * 100) / 100;

describe('sample spaces', () => {
  const bridge = createSampleBridge();
  const spent = (id: string) =>
    useActivity
      .getState()
      .today.tree.projects.flatMap((p) => p.spaces.items)
      .find((s) => s.spaceId === id)?.costUsd ?? 0;

  it('gives the rate-limit space its own conversation, files and suggestion', async () => {
    const t = await bridge.query<Timeline>('ai.timeline', { spaceId: 'waitlist' });
    const text = t.entries.map((e) => e.text).join('\n');
    expect(text).toContain('Rate-limit POST /waitlist');
    expect(text).not.toMatch(/price|pricing/i);
    expect(t.live.suggestion).toBe('Use the existing Redis');
    const changes = await bridge.query<Changes>('ai.changes', { spaceId: 'waitlist' });
    expect(changes.all.map((c) => c.path)).toContain('apps/api/src/middleware/rate-limit.ts');
    expect(changes.all.some((c) => c.path.includes('pricing'))).toBe(false);
  });

  it('never shows one space’s conversation in another', async () => {
    const firsts = new Set<string>();
    for (const s of SPACES.filter((x) =>
      ['working', 'needs', 'idle', 'review', 'paused'].includes(x.status),
    )) {
      const t = await bridge.query<Timeline>('ai.timeline', { spaceId: s.id });
      const asked = t.entries.find((e) => e.kind === 'user')?.text;
      expect(asked, s.id).toBeTruthy();
      expect(firsts.has(asked!), s.id).toBe(false);
      firsts.add(asked!);
    }
  });

  it('spends today what Activity says each space spent', async () => {
    for (const s of SPACES) {
      const { turns } = await bridge.query<{ turns: { costUsd: number }[] }>('ai.usage', { spaceId: s.id });
      expect(usd(turns.reduce((n, t) => n + t.costUsd, 0)), s.id).toBe(usd(spent(s.id)));
    }
  });

  it('keeps a timeline for a space that worked today', async () => {
    const moments = await bridge.query<{ text: string }[]>('spaces.timeline', { spaceId: 'waitlist' });
    expect(moments[0]?.text).toBe('Asked where the counters should live');
    // A space still setting up has no work yet.
    const t = await bridge.query<Timeline>('ai.timeline', { spaceId: 'invite' });
    expect(t.entries).toEqual([]);
  });

  it('keeps its cards above a message you send after them', async () => {
    const own = createSampleBridge();
    const before = await own.query<Timeline>('ai.timeline', { spaceId: 'waitlist' });
    const last = before.entries.at(-1)!.at;
    expect(before.cards?.length).toBe(2);
    for (const c of before.cards ?? []) expect(c.createdAt).toBeGreaterThan(last);
    await own.write('ai.send', { spaceId: 'waitlist', text: 'Use Redis' });
    const after = await own.query<Timeline>('ai.timeline', { spaceId: 'waitlist' });
    const sent = after.entries.find((e) => e.text === 'Use Redis')!;
    for (const c of after.cards ?? []) expect(c.createdAt).toBeLessThan(sent.at);
  });

  it('shows a message you sent now in the conversation', async () => {
    const own = createSampleBridge();
    await own.write('ai.send', { spaceId: 'skills', text: 'Add a screenshot' });
    const { waiting } = await own.write<{ waiting: { id: string } | null }>('ai.send', {
      spaceId: 'skills',
      text: 'And a table of contents',
    });
    expect(waiting).toBeTruthy();
    await own.write('ai.sendNow', { spaceId: 'skills', waitingId: waiting!.id });
    const t = await own.query<Timeline>('ai.timeline', { spaceId: 'skills' });
    expect(t.live.waiting).toEqual([]);
    expect(t.entries.some((e) => e.kind === 'user' && e.text === 'And a table of contents')).toBe(true);
  });
});
