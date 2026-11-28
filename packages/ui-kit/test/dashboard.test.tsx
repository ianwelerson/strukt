import {
  WIDGET_CATALOG,
  WIDGET_KINDS,
  parseDashboardWidget,
  type DashboardWidget,
  type WidgetKind,
} from '@strukt/shared/browser';
import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { DashboardGrid, DashboardWidgetView, formatValue, statusTone } from '../src';
import { stretchedHeights } from '../src/dashboard/Widget';
import { TimelineWidget } from '../src/dashboard';

const NOW = Date.parse('2026-11-06T10:00:00Z');
const example = (kind: WidgetKind) => {
  const entry = WIDGET_CATALOG.find((e) => e.kind === kind)!;
  return { widget: parseDashboardWidget(entry.example.widget), rows: entry.example.rows };
};
const noJunk = (el: HTMLElement) => {
  const html = el.innerHTML;
  expect(html).not.toMatch(/undefined|NaN|\[object Object\]|null/);
  expect(el.textContent).not.toMatch(/Infinity/);
};

describe('dashboard widgets render from catalog fixtures', () => {
  for (const kind of WIDGET_KINDS) {
    it(`${kind} draws its example with no undefined in the DOM`, () => {
      const { widget, rows } = example(kind);
      const { container } = render(
        <DashboardWidgetView widget={widget} result={{ rows, updatedAt: NOW - 60_000 }} now={NOW} />,
      );
      const root = container.querySelector(`[data-kind="${kind}"]`) as HTMLElement;
      expect(root).not.toBeNull();
      if (kind !== 'section') expect(root.dataset.state).toBe('ok');
      expect(root.textContent!.trim().length).toBeGreaterThan(0);
      noJunk(container);
    });
  }

  it('lays every example out on one grid', () => {
    const widgets = WIDGET_CATALOG.map((e, i) => parseDashboardWidget({ ...e.example.widget, y: i * 8 }));
    const results = Object.fromEntries(
      WIDGET_CATALOG.map((e, i) => [widgets[i]!.id, { rows: e.example.rows }]),
    );
    const { container } = render(<DashboardGrid widgets={widgets} results={results} now={NOW} />);
    expect(container.querySelectorAll('[data-widget]')).toHaveLength(WIDGET_KINDS.length);
    noJunk(container);
  });

  it('shows the stat value, its change and its trend', () => {
    const { widget, rows } = example('stat');
    render(<DashboardWidgetView widget={widget} result={{ rows }} now={NOW} />);
    expect(screen.getByText('1,284')).toBeTruthy();
    const delta = screen.getByText(/vs the window before/);
    expect(delta.textContent).toBe('+8.0% vs the window before');
    expect(delta.dataset.tone).toBe('good');
    expect(screen.getByRole('img', { name: /trend/ })).toBeTruthy();
  });

  it('gives charts a legend, hover values and a table view', async () => {
    const { widget, rows } = example('line');
    render(<DashboardWidgetView widget={widget} result={{ rows }} now={NOW} />);
    expect(screen.getByText('web')).toBeTruthy();
    expect(screen.getByText('api')).toBeTruthy();
    const cols = document.querySelectorAll('[data-kind="line"] i[title]');
    expect(cols).toHaveLength(7);
    fireEvent.mouseEnter(cols[0]!);
    expect(document.querySelector('[aria-live="polite"]')!.textContent).toMatch(/web 1m 58s, api 1m 18s/);
    await userEvent.click(screen.getByRole('button', { name: 'Show as table' }));
    expect(screen.getByRole('table', { name: 'Build time, median per day' })).toBeTruthy();
    expect(screen.getAllByRole('row')).toHaveLength(8);
  });

  it('draws a comparison: one named line per source, a legend, and every value on hover', () => {
    const widget = parseDashboardWidget({
      id: 'cmp',
      type: 'line',
      x: 0,
      y: 0,
      w: 12,
      h: 2,
      data: {
        merge: [
          { source: 'incidents', time: 'at' },
          { source: 'issues', time: 'createdAt' },
        ],
      },
      props: {
        label: 'Incidents vs issues opened',
        x: 'day',
        group: { by: '_source', y: 'count', labels: { incidents: 'Incidents', issues: 'Issues opened' } },
      },
    });
    const rows = ['2026-11-01', '2026-11-02', '2026-11-03'].flatMap((day, i) => [
      { day, _source: 'incidents', count: i },
      { day, _source: 'issues', count: 3 - i },
    ]);
    const { container } = render(<DashboardWidgetView widget={widget} result={{ rows }} now={NOW} />);
    const legend = [...container.querySelectorAll('[class*="legend"] span')].map((s) => s.textContent);
    expect(legend).toEqual(['Incidents', 'Issues opened']);
    expect(container.querySelectorAll('svg g')).toHaveLength(2);
    fireEvent.mouseEnter(container.querySelectorAll('i[title]')[1]!);
    expect(document.querySelector('[aria-live="polite"]')!.textContent).toMatch(
      /Incidents 1, Issues opened 2/,
    );
    noJunk(container);
  });

  it('keeps the table toggle in the header, and none above a single series', async () => {
    const { widget, rows } = example('bar');
    const { container } = render(<DashboardWidgetView widget={widget} result={{ rows }} now={NOW} />);
    const toggle = screen.getByRole('button', { name: 'Show as table' });
    expect(toggle.closest('[class*="head"]')).not.toBeNull();
    expect(container.querySelector('[class*="chartTop"]')).toBeNull();
    await userEvent.click(toggle);
    expect(screen.getByRole('table', { name: 'Deploys per day' })).toBeTruthy();
  });

  it('draws bars stacked, side by side and horizontal', () => {
    const base = example('bar');
    if (base.widget.type !== 'bar') throw new Error('bar');
    const rows = [
      { day: 'Mon', web: 3, api: 1 },
      { day: 'Tue', web: 0, api: 2 },
    ];
    const props = {
      ...base.widget.props,
      series: [
        { field: 'web', label: 'web' },
        { field: 'api', label: 'api' },
      ],
    };
    for (const variant of [{}, { stacked: false }, { horizontal: true }]) {
      const widget = { ...base.widget, props: { ...props, ...variant } } as DashboardWidget;
      const { container, unmount } = render(
        <DashboardWidgetView widget={widget} result={{ rows }} now={NOW} />,
      );
      expect(container.textContent).toContain('Mon');
      noJunk(container);
      unmount();
    }
  });
});

describe('empty, error, stale and waiting states', () => {
  const dataKinds = WIDGET_KINDS.filter((k) => k !== 'text' && k !== 'section');

  for (const kind of dataKinds) {
    it(`${kind} has each state`, () => {
      const { widget, rows } = example(kind);
      const view = (result?: Parameters<typeof DashboardWidgetView>[0]['result']) => {
        const r = render(<DashboardWidgetView widget={widget} result={result} now={NOW} />);
        const root = r.container.querySelector('[data-widget]') as HTMLElement;
        noJunk(r.container);
        const out = { state: root.dataset.state, text: root.textContent ?? '' };
        r.unmount();
        return out;
      };
      expect(view()).toMatchObject({
        state: 'waiting',
        text: expect.stringContaining('Waiting for the first refresh'),
      });
      expect(view({ rows: [] }).state).toBe('empty');
      const failed = view({ rows: [], error: 'The server needs a new sign-in' });
      expect(failed.state).toBe('error');
      expect(failed.text).toContain('The server needs a new sign-in');
      const kept = view({ rows, error: 'The result no longer matches the pattern' });
      expect(kept.state).toBe('ok');
      expect(kept.text).toContain('Showing the last values');
      const stale = view({ rows, stale: true, updatedAt: NOW - 2 * 3_600_000 });
      expect(stale.text).toContain('Not current. Updated 2 h ago');
    });
  }

  it('uses the spec’s empty text', () => {
    const { widget } = example('list');
    if (widget.type !== 'list') throw new Error('list');
    const w = { ...widget, props: { ...widget.props, empty: 'No deploys in the last 7 days' } };
    render(<DashboardWidgetView widget={w} result={{ rows: [] }} now={NOW} />);
    expect(screen.getByText('No deploys in the last 7 days')).toBeTruthy();
  });

  it('treats rows without a usable number as empty', () => {
    const { widget } = example('stat');
    const { container } = render(
      <DashboardWidgetView widget={widget} result={{ rows: [{ value: 'n/a' }] }} now={NOW} />,
    );
    expect((container.querySelector('[data-widget]') as HTMLElement).dataset.state).toBe('empty');
  });
});

describe('links to items', () => {
  it('turns rows with an http(s) url into links and leaves the rest plain', () => {
    const { widget } = example('list');
    const rows = [
      { name: 'ok', commit: 'a', state: 'READY', at: NOW, _link: 'https://example.com/d/1' },
      { name: 'script', commit: 'b', state: 'READY', at: NOW, _link: 'javascript:alert(1)' },
      { name: 'file', commit: 'c', state: 'READY', at: NOW, _link: 'file:///etc/passwd' },
      { name: 'none', commit: 'd', state: 'READY', at: NOW },
    ];
    const { container } = render(<DashboardWidgetView widget={widget} result={{ rows }} now={NOW} />);
    const links = container.querySelectorAll('a');
    expect(links).toHaveLength(1);
    expect(links[0]!.getAttribute('href')).toBe('https://example.com/d/1');
    expect(links[0]!.getAttribute('rel')).toBe('noopener noreferrer');
    expect(links[0]!.getAttribute('title')).toContain('example.com');
    expect(container.innerHTML).not.toContain('javascript:');
    expect(container.innerHTML).not.toContain('file:');
  });

  it('labels a timeline axis with each day once', () => {
    const day = 86_400_000;
    const start = Date.UTC(2026, 10, 24, 12);
    const { container } = render(
      <TimelineWidget
        props={{ label: 'Incidents', kinds: [{ label: 'Major' }, { label: 'Minor' }] } as never}
        events={[0, 2, 3].map((d, i) => ({
          start: start + d * day,
          end: null,
          title: `e${i}`,
          kind: i % 2,
          href: null,
        }))}
      />,
    );
    const labels = [...container.querySelectorAll('[aria-hidden="true"] span')].map((el) => el.textContent);
    expect(labels.length).toBeGreaterThan(1);
    expect(new Set(labels).size).toBe(labels.length);
  });
  it('links table rows, status rows, timeline marks and a stat', () => {
    for (const kind of ['table', 'status', 'timeline', 'stat'] as const) {
      const { widget, rows } = example(kind);
      const withLinks =
        kind === 'status' ? rows.map((r, i) => ({ ...r, _link: `https://example.com/s/${i}` })) : rows;
      const { container, unmount } = render(
        <DashboardWidgetView widget={widget} result={{ rows: withLinks }} now={NOW} />,
      );
      const hrefs = [...container.querySelectorAll('a')].map((a) => a.getAttribute('href'));
      expect(hrefs.length, kind).toBeGreaterThan(0);
      for (const h of hrefs) expect(h).toMatch(/^https:\/\/example\.com\//);
      unmount();
    }
  });

  it('routes clicks through the app’s link handler', async () => {
    const { widget, rows } = example('list');
    const onOpenLink = vi.fn();
    render(
      <DashboardGrid
        widgets={[widget]}
        results={{ [widget.id]: { rows } }}
        now={NOW}
        onOpenLink={onOpenLink}
      />,
    );
    await userEvent.click(screen.getAllByRole('link')[0]!);
    expect(onOpenLink).toHaveBeenCalledWith('https://example.com/d/1');
  });

  it('draws text as markdown without HTML and drops unsafe links', () => {
    const widget = parseDashboardWidget({
      id: 'note',
      type: 'text',
      x: 0,
      y: 0,
      w: 4,
      h: 1,
      props: {
        markdown:
          'Hi <img src=x onerror=alert(1)> **bold** `code`\n\n- one\n- [two](https://example.com/two)',
      },
    });
    const { container } = render(<DashboardWidgetView widget={widget} now={NOW} />);
    expect(container.querySelector('img')).toBeNull();
    expect(container.textContent).toContain('<img src=x onerror=alert(1)>');
    expect(container.querySelector('b')!.textContent).toBe('bold');
    expect(container.querySelectorAll('li')).toHaveLength(2);
    expect(container.querySelector('a')!.getAttribute('href')).toBe('https://example.com/two');
  });
});

describe('formatting and status', () => {
  it('formats values without undefined', () => {
    expect(formatValue(112_000, 'duration')).toBe('1m 52s');
    expect(formatValue(99.96, 'percent')).toBe('99.96%');
    expect(formatValue(0.412, 'ratio')).toBe('41.2%');
    expect(formatValue(1284)).toBe('1,284');
    expect(formatValue(4.5, 'money')).toBe('$4.5');
    expect(formatValue(1_200_000, 'bytes')).toBe('1.2 MB');
    expect(formatValue(undefined)).toBe('—');
    expect(formatValue(null, 'text')).toBe('—');
  });

  it('maps states to tones, the spec’s map first', () => {
    expect(statusTone('READY')).toBe('ok');
    expect(statusTone('ERROR')).toBe('bad');
    expect(statusTone('in progress')).toBe('run');
    expect(statusTone('weird')).toBe('unknown');
    expect(statusTone('weird', { weird: 'warn' })).toBe('warn');
    expect(statusTone('READY', { ready: 'bad' })).toBe('bad');
  });
});

describe('the grid sizes widgets to their content', () => {
  it('stretches a short widget to the bottom of its band when the cells under it are free', () => {
    const at = (id: string, x: number, y: number, w: number, h: number) => ({ id, x, y, w, h });
    expect(
      stretchedHeights([
        at('stat', 0, 0, 3, 1),
        at('list', 3, 0, 4, 2),
        at('status', 7, 0, 5, 2),
        at('chart', 0, 2, 12, 2),
      ]),
    ).toEqual({ stat: 2, list: 2, status: 2, chart: 2 });
    // Two stats stacked in a column stay one row each.
    expect(stretchedHeights([at('a', 0, 0, 3, 1), at('b', 0, 1, 3, 1), at('list', 3, 0, 9, 2)])).toEqual({
      a: 1,
      b: 1,
      list: 2,
    });
  });

  it('gives only charts a height of their own', () => {
    const css = readFileSync(join(import.meta.dirname, '../src/dashboard/Dashboard.module.css'), 'utf8');
    expect(css).toMatch(/grid-auto-rows: auto/);
    expect(css).not.toMatch(/minmax\(118px/);
  });

  it('marks series 3 and 4 with a pattern too, so color is never the only cue', () => {
    const css = readFileSync(join(import.meta.dirname, '../src/dashboard/Dashboard.module.css'), 'utf8');
    expect(css).toMatch(/g\.s3 path:not\(\.fill\) \{\s*stroke-dasharray/);
    expect(css).toMatch(/g\.s4 path:not\(\.fill\) \{\s*stroke-dasharray/);
    expect(css).toMatch(/\.legend \.s3 i/);
  });
});

describe('styles follow the theme and the type scale', () => {
  const css = readFileSync(join(import.meta.dirname, '../src/dashboard/Dashboard.module.css'), 'utf8');
  it('uses no literal colors', () => {
    expect(css.replace(/\/\*[\s\S]*?\*\//g, '')).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i);
  });
  it('sets nothing under 11.5 px', () => {
    for (const m of css.matchAll(/font(?:-size)?:\s*([\d.]+)px/g))
      expect(Number(m[1])).toBeGreaterThanOrEqual(11.5);
  });
  it('turns motion off for reduced motion', () => {
    expect(css).toContain('prefers-reduced-motion: reduce');
  });
});
