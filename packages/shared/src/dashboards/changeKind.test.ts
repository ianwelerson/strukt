import { describe, expect, it } from 'vitest';
import { dashboardChange, parseDashboardSpec, type DashboardSpec } from './index';

const spec = (): DashboardSpec =>
  parseDashboardSpec({
    version: 1,
    id: 'deploys',
    title: 'Deploys',
    vars: { range: '7d' },
    controls: [{ kind: 'range', var: 'range', options: ['24h', '7d'] }],
    sources: {
      web: {
        server: 'deploy-host',
        tool: 'list_deployments',
        args: { since: '{{now-var.range}}' },
        read: { from: 'structured', path: '$.deployments[*]' },
      },
    },
    widgets: [
      {
        id: 'fails',
        type: 'stat',
        x: 0,
        y: 0,
        w: 3,
        h: 1,
        data: { source: 'web', filter: { state: 'ERROR' }, reduce: 'count' },
        props: { label: 'Failed deploys', good: 'low' },
      },
    ],
  });

describe('small edits and structural changes', () => {
  it('calls the same spec no change', () => {
    expect(dashboardChange(spec(), spec())).toEqual({ kind: 'none', what: [] });
  });

  it('counts renames, moves and a widget’s words as small', () => {
    const after = spec();
    after.title = 'Web deploys';
    after.description = 'For the web team';
    after.widgets[0] = { ...after.widgets[0]!, x: 3, w: 4 } as DashboardSpec['widgets'][number];
    (after.widgets[0]!.props as { label: string }).label = 'Failed';
    const change = dashboardChange(spec(), after);
    expect(change.kind).toBe('small');
    expect(change.what).toEqual([
      'renames it Web deploys',
      'changes its description',
      'moves or resizes widgets',
      'changes widget labels',
    ]);
  });

  it('counts widgets, sources, data, defaults, refresh and the bar as structural', () => {
    const cases: ((s: DashboardSpec) => void)[] = [
      (s) => s.widgets.push({ ...s.widgets[0]!, id: 'more', y: 1 }),
      (s) => (s.widgets = []),
      (s) => (s.sources.web!.tool = 'list_builds'),
      (s) => ((s.widgets[0] as { data: { reduce: string } }).data.reduce = 'latest'),
      (s) => ((s.widgets[0]!.props as { good: string }).good = 'high'),
      (s) => (s.vars.range = '24h'),
      (s) => (s.refresh = '1h'),
      (s) => (s.controls = []),
    ];
    for (const change of cases) {
      const after = spec();
      change(after);
      expect(dashboardChange(spec(), after).kind).toBe('structural');
    }
  });

  it('counts a new or deleted dashboard as structural', () => {
    expect(dashboardChange(null, spec()).kind).toBe('structural');
    expect(dashboardChange(spec(), null).kind).toBe('structural');
  });
});
