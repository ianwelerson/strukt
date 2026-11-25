import { describe, expect, it } from 'vitest';
import {
  judgePreview,
  waitForPreview,
  matchRequest,
  onlyNonUi,
  parseFlow,
  parseRequestRules,
  parseScreenSizes,
  previewUrl,
  sizeLabel,
  templateNamesCommit,
} from './verify';

describe('screen sizes', () => {
  it('reads × or x, commas or lines, and drops repeats', () => {
    expect(parseScreenSizes('390×844, 1440x900\n390x844').map(sizeLabel)).toEqual(['390×844', '1440×900']);
    expect(parseScreenSizes('  ')).toEqual([]);
  });
  it('refuses a size it cannot read', () => {
    expect(() => parseScreenSizes('390 by 844')).toThrow(/isn't a screen size/);
    expect(() => parseScreenSizes('10x10')).toThrow(/outside/);
  });
});

describe('flows', () => {
  it('reads one step per line', () => {
    expect(
      parseFlow(
        '# open the plan\nclick text=Yearly\ntype #email {testEmail}\nscroll\nwait 200\npress Enter',
        {
          testEmail: 'qa@example.com',
        },
      ),
    ).toEqual([
      { do: 'click', target: 'text=Yearly' },
      { do: 'type', target: '#email', text: 'qa@example.com' },
      { do: 'scroll', by: 600 },
      { do: 'wait', ms: 200 },
      { do: 'press', key: 'Enter' },
    ]);
  });
  it('says which line it cannot read', () => {
    expect(() => parseFlow('click a\njump b')).toThrow(/line 2/);
    expect(() => parseFlow('goto https://elsewhere.example')).toThrow(/same site/);
  });
});

describe('preview URLs', () => {
  it('fills the template and waits for a PR number when it needs one', () => {
    const vars = { branch: 'feat/Yearly price', sha: 'abcdef1234567890' };
    expect(previewUrl('https://{slug}.preview.example/?v={short}', vars)).toBe(
      'https://feat-yearly-price.preview.example/?v=abcdef1',
    );
    expect(previewUrl('https://pr-{pr}.preview.example', vars)).toBeNull();
    expect(previewUrl('https://pr-{pr}.preview.example', { ...vars, pr: 12 })).toBe(
      'https://pr-12.preview.example',
    );
    expect(templateNamesCommit('https://x/{sha}')).toBe(true);
    expect(templateNamesCommit('https://{branch}.x')).toBe(false);
  });
});

describe('non-UI files', () => {
  it('skips visual checks only when every file matches', () => {
    const p = '**/*.test.*, docs/**, *.md';
    expect(onlyNonUi(['src/a.test.ts', 'docs/x/y.md', 'README.md'], p)).toBe(true);
    expect(onlyNonUi(['src/a.test.ts', 'src/a.tsx'], p)).toBe(false);
  });
});

describe('requests that create real data', () => {
  const rules = parseRequestRules('POST /api/billing/*\nDELETE /api/users/**');
  it('matches method and path', () => {
    expect(matchRequest(rules, 'post', 'http://127.0.0.1:3000/api/billing/charge?x=1')?.text).toBe(
      'POST /api/billing/*',
    );
    expect(matchRequest(rules, 'GET', 'http://127.0.0.1:3000/api/billing/charge')).toBeUndefined();
    expect(matchRequest(rules, 'POST', 'http://127.0.0.1:3000/api/billing/a/b')).toBeUndefined();
    expect(matchRequest(rules, 'DELETE', 'http://127.0.0.1/api/users/1/sessions')).toBeDefined();
  });
  it('refuses a rule without a path', () => {
    expect(() => parseRequestRules('POST api/billing')).toThrow(/starts with \//);
    expect(() => parseRequestRules('SEND /x')).toThrow(/method/);
  });
});

describe('waiting for a preview', () => {
  const commit = { sha: 'def5678aaaa', committedAt: 1000 };
  it('judges by the commit it names, else by when it was deployed', () => {
    expect(judgePreview({ url: 'u', state: 'ready', sha: 'def5678' }, commit)).toBe('ready');
    expect(judgePreview({ url: 'u', state: 'ready', sha: 'abc1234' }, commit)).toBe('stale');
    expect(judgePreview({ url: 'u', state: 'ready', deployedAt: 999 }, commit)).toBe('stale');
    expect(judgePreview({ url: 'u', state: 'ready', deployedAt: 1000 }, commit)).toBe('ready');
    expect(judgePreview({ url: 'u', state: 'ready' }, commit)).toBe('unknown');
    expect(judgePreview(null, commit)).toBe('missing');
  });

  it('keeps looking until the cap, then says what did deploy', async () => {
    let t = 0;
    const seen = [
      { url: 'u', state: 'building' as const },
      { url: 'u', state: 'ready' as const, sha: 'abc1234' },
    ];
    let n = 0;
    const r = await waitForPreview(async () => seen[Math.min(n++, 1)]!, commit, {
      capMs: 60_000,
      everyMs: 10_000,
      now: () => t,
      sleep: async (ms) => void (t += ms),
    });
    expect(r).toMatchObject({ verdict: 'stale', seen: { sha: 'abc1234' } });
    // A last look right at the cap.
    expect(r.waitedMs).toBe(60_000);
    expect(n).toBe(7);
    const ready = await waitForPreview(async () => ({ url: 'u', state: 'ready', sha: 'def5678' }), commit);
    expect(ready.verdict).toBe('ready');
  });
});
