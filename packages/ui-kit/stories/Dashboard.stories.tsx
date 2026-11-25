import type { Meta, StoryObj } from '@storybook/react-vite';
import {
  WIDGET_CATALOG,
  parseDashboardSpec,
  parseDashboardWidget,
  type WidgetResult,
} from '@strukt/shared/browser';
import { DashboardGrid, DashboardWidgetView } from '../src';

const meta: Meta = { title: 'Dashboard' };
export default meta;

const NOW = Date.parse('2026-11-06T10:00:00Z');
const day = (i: number) => new Date(Date.UTC(2026, 9, 24 + i)).toISOString();
const wave = (n: number, base: number, amp: number, seed: number) =>
  Array.from({ length: n }, (_, i) =>
    Math.max(0, Math.round(base + amp * Math.sin(i * 0.9 + seed) + ((i * seed) % 3))),
  );

const spec = parseDashboardSpec({
  version: 1,
  id: 'deploys',
  title: 'Deploys',
  sources: {
    deploys: {
      server: 'deploy-host',
      tool: 'list_deployments',
      read: { from: 'structured', path: '$.deployments[*]' },
      link: 'url',
    },
  },
  widgets: [
    {
      id: 'total',
      type: 'stat',
      x: 0,
      y: 0,
      w: 3,
      h: 1,
      data: { source: 'deploys', reduce: 'count' },
      props: { label: 'Deploys, 14 days', previous: 'before', good: 'high', spark: 'perDay' },
    },
    {
      id: 'failed',
      type: 'stat',
      x: 3,
      y: 0,
      w: 3,
      h: 1,
      data: { source: 'deploys', reduce: 'count' },
      props: { label: 'Failed', note: 'where', link: 'https://example.com/deployments?state=error' },
    },
    {
      id: 'build',
      type: 'stat',
      x: 6,
      y: 0,
      w: 3,
      h: 1,
      data: { source: 'deploys' },
      props: { label: 'Median build', format: 'duration', previous: 'before', good: 'low' },
    },
    {
      id: 'prod',
      type: 'status',
      x: 9,
      y: 0,
      w: 3,
      h: 1,
      data: { source: 'deploys' },
      props: { label: 'Production now', value: 'age' },
    },
    {
      id: 'per-day',
      type: 'bar',
      x: 0,
      y: 1,
      w: 7,
      h: 2,
      data: { source: 'deploys' },
      props: {
        label: 'Deploys per day',
        x: 'day',
        series: [
          { field: 'web', label: 'web' },
          { field: 'api', label: 'api' },
        ],
      },
    },
    {
      id: 'latest',
      type: 'list',
      x: 7,
      y: 1,
      w: 5,
      h: 2,
      data: { source: 'deploys' },
      props: { label: 'Latest deploys', title: 'name', meta: 'commit', status: 'state', time: 'at' },
    },
    {
      id: 'build-time',
      type: 'line',
      x: 0,
      y: 3,
      w: 12,
      h: 2,
      data: { source: 'deploys' },
      props: {
        label: 'Build time, median per day',
        x: 'day',
        series: [
          { field: 'web', label: 'web' },
          { field: 'api', label: 'api' },
        ],
        yFormat: 'duration',
      },
    },
  ],
});

const web = wave(14, 5, 2.4, 11);
const api = wave(14, 2, 1.6, 23);
const results: Record<string, WidgetResult> = {
  total: { rows: [{ value: 112, before: 100, perDay: web.map((v, i) => v + api[i]!) }] },
  failed: { rows: [{ value: 3, where: '2 on staging, 1 preview' }] },
  build: { rows: [{ value: 112_000, before: 126_000 }] },
  prod: {
    rows: [
      { name: 'web', state: 'ready', age: '12m' },
      { name: 'api', state: 'ready', age: '3h' },
    ],
  },
  'per-day': { rows: web.map((v, i) => ({ day: day(i), web: v, api: api[i] })) },
  latest: {
    rows: [
      {
        name: 'web production',
        commit: 'a41c9e2 on main, Pricing toggle',
        state: 'READY',
        at: NOW - 12 * 60_000,
        _link: 'https://example.com/d/1',
      },
      {
        name: 'web preview',
        commit: '7d02b1f on yearly-price',
        state: 'BUILDING',
        at: NOW - 20_000,
        _link: 'https://example.com/d/2',
      },
      {
        name: 'web staging',
        commit: '19be004 on staging, Plan limits',
        state: 'ERROR',
        at: NOW - 3_600_000,
        _link: 'https://example.com/d/3',
      },
      {
        name: 'api production',
        commit: '5c8e7aa on main, Waitlist export',
        state: 'READY',
        at: NOW - 3 * 3_600_000,
      },
    ],
  },
  'build-time': {
    rows: wave(14, 118, 22, 5).map((v, i) => ({
      day: day(i),
      web: v * 1000,
      api: wave(14, 64, 14, 9)[i]! * 1000,
    })),
  },
};

export const Deploys: StoryObj = {
  render: () => (
    <div style={{ maxWidth: 1100 }}>
      <DashboardGrid widgets={spec.widgets} results={results} now={NOW} onOpenLink={() => {}} />
    </div>
  ),
};

const gallery = WIDGET_CATALOG.map((e) => ({ entry: e, widget: parseDashboardWidget(e.example.widget) }));

export const Components: StoryObj = {
  render: () => (
    <div
      style={{
        display: 'grid',
        gridTemplateColumns: 'repeat(auto-fill, minmax(300px, 1fr))',
        gap: 16,
        maxWidth: 1100,
      }}
    >
      {gallery.map(({ entry, widget }) => (
        <div key={entry.kind} style={{ display: 'flex', flexDirection: 'column', gap: 8, minHeight: 200 }}>
          <DashboardWidgetView widget={widget} result={{ rows: entry.example.rows }} now={NOW} />
          <code style={{ color: 'var(--fg-hi)' }}>{entry.kind}</code>
          <span style={{ color: 'var(--fg-lo)', fontSize: 12.5 }}>{entry.summary}</span>
        </div>
      ))}
    </div>
  ),
};

export const States: StoryObj = {
  render: () => {
    const list = parseDashboardWidget(WIDGET_CATALOG.find((e) => e.kind === 'list')!.example.widget);
    const rows = WIDGET_CATALOG.find((e) => e.kind === 'list')!.example.rows;
    return (
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fill, minmax(300px, 1fr))',
          gap: 16,
          maxWidth: 1100,
        }}
      >
        <DashboardWidgetView widget={list} now={NOW} />
        <DashboardWidgetView widget={list} result={{ rows: [] }} now={NOW} />
        <DashboardWidgetView
          widget={list}
          result={{ rows: [], error: 'The server needs a new sign-in' }}
          now={NOW}
        />
        <DashboardWidgetView
          widget={list}
          result={{ rows, error: 'list_deployments said: project not found' }}
          now={NOW}
        />
        <DashboardWidgetView
          widget={list}
          result={{ rows, stale: true, updatedAt: NOW - 2 * 3_600_000 }}
          now={NOW}
        />
      </div>
    );
  },
};
