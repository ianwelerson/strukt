/**
 * The plain-browser preview's sample dashboard follows its range: "14 days" draws 14 days of
 * deploys, not the example's 7.
 */
import { describe, expect, it } from 'vitest';
import { SAMPLE_SERVERS, SAMPLE_SPEC, SAMPLE_TOOLS, sampleResults } from '../src/project/dashboards/sample';
import { sampleOverview } from '../src/project/sample';

const perDay = (vars?: Record<string, unknown>) => sampleResults(SAMPLE_SPEC.id, vars)['per-day']!.rows;

describe('the sample dashboard', () => {
  it('draws as many days as the range, ending on the same day', () => {
    expect(SAMPLE_SPEC.vars.range).toBe('14d');
    for (const [range, n] of [
      [undefined, 14],
      ['14d', 14],
      ['7d', 7],
      ['30d', 30],
      ['24h', 1],
    ] as const) {
      const rows = perDay(range ? { range } : {});
      expect(rows, String(range)).toHaveLength(n);
      const days = rows.map((r) => Date.parse(String(r.day)));
      for (let i = 1; i < days.length; i++) expect(days[i]! - days[i - 1]!).toBe(86_400_000);
      expect(rows.at(-1)!.day).toBe(perDay({ range: '7d' }).at(-1)!.day);
      expect(rows.every((r) => typeof r.count === 'number')).toBe(true);
    }
  });
});

describe('the preview project page', () => {
  it('lists on its Overview the dashboards its Dashboards tab shows, with server names', () => {
    const list = sampleOverview('web', 'month').dashboards;
    expect(list.map((d) => d.title)).toEqual([
      'Deploys',
      'Issues',
      'Uptime and incidents',
      'Incidents vs issues',
    ]);
    expect(list.flatMap((d) => d.servers)).not.toContain('tracker');
  });
});

describe('the preview servers', () => {
  it('each offer tools to Add widget', () => {
    for (const server of SAMPLE_SERVERS)
      expect(SAMPLE_TOOLS[server.id]?.length, server.id).toBeGreaterThan(0);
  });
});
