import { describe, expect, it } from 'vitest';
import {
  FAKE_STATUSES,
  DEMO_BRANCHES,
  DEMO_HOST_ID,
  DEMO_TRACKER_ID,
  demoItems,
  demoPrs,
  demoReply,
  demoReviewRequests,
} from '@strukt/providers/testing';
import { createProviders } from './providers';

describe('demo mode', () => {
  it('adds the demo tracker and code host with the scripted agent, and only with STRUKT_DEMO', async () => {
    const demo = createProviders({ env: { STRUKT_DEMO: '1' } });
    expect(demo.get('agent').displayName).toBe('Fake Claude');
    const tracker = demo.get('tracker', DEMO_TRACKER_ID);
    const host = demo.get('code_host', DEMO_HOST_ID);
    expect((await tracker.listAssigned()).length).toBeGreaterThan(14);
    expect((await host.listReviewRequests()).length).toBe(demoReviewRequests().length);
    expect(demo.manifest('tracker', DEMO_TRACKER_ID)?.authMethods).toEqual(['none']);
    // Only the demo's: GitHub (and the GitHub CLI's login) and Linear are never there.
    expect(demo.list('code_host').map((m) => m.id)).toEqual([DEMO_HOST_ID]);
    expect(demo.list('tracker').map((m) => m.id)).toEqual([DEMO_TRACKER_ID]);

    const plain = createProviders({ env: { STRUKT_FAKE_AGENT: '1' } });
    expect(plain.find('tracker', DEMO_TRACKER_ID)).toBeUndefined();
    expect(plain.find('code_host', 'github')).toBeDefined();
  });

  it('owns the seed script’s local bare repos as remotes', () => {
    const host = createProviders({ env: { STRUKT_DEMO: '1' } }).get('code_host', DEMO_HOST_ID);
    expect(host.parseRemote('/tmp/sdemo/remotes/harbor-labs/harbor.git')).toEqual({
      host: DEMO_HOST_ID,
      owner: 'harbor-labs',
      name: 'harbor',
    });
    expect(host.parseRemote('git@elsewhere.example:a/b.git')).toBeNull();
  });

  it('keeps its issues consistent: known statuses, parents and blockers that exist', () => {
    const items = demoItems();
    const keys = new Set(items.map((i) => i.key));
    const statuses = new Set(FAKE_STATUSES.map((s) => s.id));
    for (const i of items) {
      expect(statuses.has(i.status)).toBe(true);
      if (i.parent) expect(keys.has(i.parent)).toBe(true);
      for (const b of i.blockedBy ?? []) expect(keys.has(b)).toBe(true);
    }
  });

  it('asks you to review everyone else’s PRs and finds yours by the spaces’ branches', async () => {
    const prs = demoPrs();
    expect(demoReviewRequests().every((r) => prs.find((p) => p.number === r.number)?.author !== 'you')).toBe(
      true,
    );
    const host = createProviders({ env: { STRUKT_DEMO: '1' } }).get('code_host', DEMO_HOST_ID);
    const repo = { host: DEMO_HOST_ID, owner: 'harbor-labs', name: 'harbor' };
    for (const branch of Object.values(DEMO_BRANCHES))
      expect((await host.prForBranch(repo, branch))?.author).toBe('you');
  });

  it('answers like work, not an echo', () => {
    expect(demoReply('What needs me today?')).toContain('PR #50');
    expect(demoReply('Fix the yearly price')).toContain('$24.17');
    // In a space, a message that names no work gets that space's own answer.
    const rate = demoReply('What is the status?', 'Rate-limit the waitlist endpoint');
    const board = demoReply('What is the status?', 'Board filters persist in the URL');
    expect(rate).toContain('429');
    expect(board).toContain('useBoardFilters');
    expect(rate).not.toBe(board);
    expect(demoReply('anything else')).not.toMatch(/^Done:/);
  });
});
