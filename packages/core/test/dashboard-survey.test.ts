import { openDatabase, type Database } from '@strukt/db';
import {
  parseDashboardSpec,
  sampledFields,
  type DashboardSpec,
  type DashboardWidgetInput,
  type WidgetData,
} from '@strukt/shared';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  createCore,
  createDashboardBuilder,
  createDashboards,
  dataKeyOf,
  duplicateViews,
  projectSpecSource,
  rowsFromRaw,
  suggestComparisons,
  suggestView,
  toolUse,
  phraseOf,
  topicsOf,
  transform,
  type Core,
  type DashboardBuilder,
  type McpCaller,
  type McpToolInfo,
} from '../src';

const ro = { readOnlyHint: true };
const day = (d: number, h = 9) => new Date(Date.UTC(2026, 10, d, h)).toISOString();

/** An uptime service with more than monitors: incidents, on-call, status pages, heartbeats, logs. */
const UPTIME_TOOLS: McpToolInfo[] = [
  { name: 'monitors', annotations: ro },
  {
    name: 'monitor',
    annotations: ro,
    inputSchema: { required: ['monitor_id'], properties: { monitor_id: {} } },
  },
  {
    name: 'monitor_response_times',
    annotations: ro,
    inputSchema: { required: ['monitor_id'], properties: { monitor_id: {} } },
  },
  { name: 'incidents', annotations: ro },
  { name: 'on_calls', annotations: ro },
  { name: 'on_call_events', annotations: ro },
  { name: 'status_pages', annotations: ro },
  { name: 'status_page_reports', annotations: ro },
  { name: 'heartbeats', annotations: ro },
  { name: 'query', annotations: ro, inputSchema: { required: ['sql'], properties: { sql: {} } } },
  { name: 'query_help', annotations: ro },
  { name: 'acknowledge_incident', annotations: { destructiveHint: false } },
  { name: 'remove_monitor', annotations: { destructiveHint: true } },
  { name: 'list_releases' },
];
const TRACKER_TOOLS: McpToolInfo[] = [{ name: 'list_issues', annotations: ro }];

const RESULTS: Record<string, unknown> = {
  monitors: {
    data: [
      { pronounceable_name: 'example.com', status: 'up', availability: 99.98 },
      { pronounceable_name: 'api.example.com', status: 'down', availability: 98.1 },
      { pronounceable_name: 'docs', status: 'paused', availability: 100 },
    ],
  },
  incidents: {
    data: [
      { name: 'api down', started_at: day(1), resolved_at: day(1, 10), status: 'resolved' },
      { name: 'api slow', started_at: day(3), resolved_at: day(3, 11), status: 'resolved' },
      { name: 'site 502', started_at: day(4), status: 'started' },
    ],
  },
  on_calls: { data: [{ name: 'Primary', user: 'Sam', ends_at: day(9) }] },
  on_call_events: { data: [] },
  status_pages: {
    data: [
      { company_name: 'Example', subdomain: 'status', aggregate_state: 'operational' },
      { company_name: 'Example API', subdomain: 'api-status', aggregate_state: 'degraded' },
    ],
  },
  status_page_reports: {
    data: [{ title: 'Planned work', created_at: day(2), aggregate_state: 'maintenance' }],
  },
  heartbeats: {
    data: [
      { name: 'backup', status: 'up' },
      { name: 'cron', status: 'down' },
    ],
  },
  list_issues: {
    issues: [
      { title: 'Plans page price', createdAt: day(1), completedAt: day(2), state: 'Done' },
      { title: 'Waitlist code', createdAt: day(2), state: 'Todo' },
      { title: 'Footer links', createdAt: day(4), completedAt: day(5), state: 'Done' },
    ],
  },
};

let base: string;
let database: Database;
let core: Core;
let builder: DashboardBuilder;
let dashboards: ReturnType<typeof createDashboards>;
let projectId: string;
let called: string[];

beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'strukt-survey-')));
  database = openDatabase({ file: ':memory:' });
  core = createCore(database, { dataDir: join(base, 'data') });
  projectId = core.projects.create({ repoPath: base, name: 'web' }).id;
  called = [];
  const mcp: McpCaller = {
    server: (_p, id) =>
      id === 'uptime' || id === 'tracker' ? { key: id, displayName: id, enabled: true } : null,
    listTools: async (_p, id) => (id === 'uptime' ? UPTIME_TOOLS : TRACKER_TOOLS),
    callTool: async (_p, _s, tool) => {
      called.push(tool);
      return { text: JSON.stringify(RESULTS[tool] ?? {}), structured: RESULTS[tool] };
    },
  };
  dashboards = createDashboards({
    database,
    specs: projectSpecSource({ files: core.dashboardFiles, projectIds: () => [projectId] }),
    mcp,
    now: () => Date.UTC(2026, 10, 6),
  });
  builder = createDashboardBuilder({
    dashboards,
    files: {
      get: (p, id) => (p === null ? core.appDashboardFiles.get(id) : core.dashboardFiles.get(p, id)),
      save: (p, spec) => (p === null ? core.appDashboardFiles.save(spec) : core.dashboardFiles.save(p, spec)),
    },
    now: () => Date.UTC(2026, 10, 6),
  });
});
afterEach(() => {
  database.close();
  rmSync(base, { recursive: true, force: true });
});

/** A spec laid out from the survey's suggestions: every view and every comparison, one per row. */
function specFrom(survey: Awaited<ReturnType<DashboardBuilder['survey']>>): DashboardSpec {
  const sources: Record<string, unknown> = {};
  const widgets: DashboardWidgetInput[] = [];
  let y = 0;
  for (const s of survey.servers)
    for (const g of s.groups)
      for (const t of g.tools)
        if (t.view && t.source && t.sourceId) {
          sources[t.sourceId] = t.source;
          widgets.push({
            ...t.view.widget,
            id: `w${widgets.length}`,
            x: 0,
            y,
            w: 12,
          } as DashboardWidgetInput);
          y += t.view.widget.h;
        }
  for (const c of survey.comparisons) {
    widgets.push({ ...c.widget, id: `w${widgets.length}`, x: 0, y, w: 12 } as DashboardWidgetInput);
    y += c.widget.h;
  }
  return parseDashboardSpec({ version: 1, id: 'everything', title: 'Everything', sources, widgets });
}

describe('surveying a server (UF-015)', () => {
  it('reads every tool, groups the read ones by topic and samples those that need no arguments', async () => {
    const survey = await builder.survey({ projectId, servers: [{ server: 'uptime' }] });
    const groups = Object.fromEntries(
      survey.servers[0]!.groups.map((g) => [g.topic, g.tools.map((t) => `${t.tool}:${t.use}`)]),
    );
    expect(groups).toMatchObject({
      monitor: ['monitors:sample', 'monitor:needs-args', 'monitor_response_times:needs-args'],
      incident: ['incidents:sample'],
      'on call': ['on_calls:sample', 'on_call_events:sample'],
      'status page': ['status_pages:sample', 'status_page_reports:sample'],
      heartbeat: ['heartbeats:sample'],
      query: ['query:needs-args', 'query_help:reference'],
      release: ['list_releases:asks-first'],
    });
    // Nothing that changes things, and no call to a tool that needs arguments or isn't read-only.
    expect(JSON.stringify(survey)).not.toMatch(/remove_monitor|acknowledge_incident/);
    expect(called.sort()).toEqual(
      [
        'heartbeats',
        'incidents',
        'monitors',
        'on_call_events',
        'on_calls',
        'status_page_reports',
        'status_pages',
      ].sort(),
    );
    const needs = survey.servers[0]!.groups.flatMap((g) => g.tools).find((t) => t.tool === 'query');
    expect(needs?.needs).toEqual(['sql']);
    expect(JSON.stringify(survey)).not.toContain('undefined');
  });

  it('suggests the view that fits each piece of data', async () => {
    const survey = await builder.survey({ projectId, servers: [{ server: 'uptime' }] });
    const view = (tool: string) =>
      survey.servers[0]!.groups.flatMap((g) => g.tools).find((t) => t.tool === tool)?.view?.widget.type;
    expect(view('monitors')).toBe('status');
    expect(view('heartbeats')).toBe('status');
    expect(view('incidents')).toBe('list');
    expect(view('status_pages')).toBe('status');
    expect(view('on_call_events')).toBeUndefined();
    const monitors = survey.servers[0]!.groups[0]!.tools[0]!;
    expect(monitors.source).toMatchObject({
      server: 'uptime',
      tool: 'monitors',
      read: { path: '$.data[*]' },
    });
  });

  it('caps how many tools one survey samples', async () => {
    const many: McpToolInfo[] = Array.from({ length: 20 }, (_, i) => ({
      name: `list_thing${i}`,
      annotations: ro,
    }));
    const b = createDashboardBuilder({
      dashboards: { ...dashboards, tools: async () => many },
      files: {
        get: () => null,
        save: () => parseDashboardSpec({ version: 1, id: 'x', title: 'x', widgets: [] }),
      },
    });
    const survey = await b.survey({ projectId, servers: [{ server: 'uptime' }] });
    expect(survey.notSampled).toHaveLength(4);
  });
});

describe('one view per piece of data (UF-016)', () => {
  it('a build never suggests two widgets over the same tool and fields', async () => {
    const survey = await builder.survey({
      projectId,
      servers: [{ server: 'uptime' }, { server: 'tracker' }],
    });
    const spec = specFrom(survey);
    expect(spec.widgets.length).toBeGreaterThan(5);
    expect(duplicateViews(spec)).toEqual([]);
    const keys = spec.widgets.map((w) => dataKeyOf(spec, w));
    expect(new Set(keys).size).toBe(keys.length);
    // And the builder accepts the whole of it as one dashboard.
    const plan = await builder.preview({ projectId, spec });
    expect(Object.keys(plan.results)).toHaveLength(spec.widgets.length);
  });

  const ALL = {
    inc: { server: 'uptime', tool: 'incidents', read: { from: 'structured', path: '$.data[*]' } },
    same: { server: 'uptime', tool: 'incidents', read: { from: 'structured', path: '$.data[*]' } },
    issues: { server: 'tracker', tool: 'list_issues', read: { from: 'structured', path: '$.issues[*]' } },
  };
  /** A spec of these widgets with only the sources they read. */
  const spec = (widgets: unknown[]) =>
    parseDashboardSpec({
      version: 1,
      id: 'd',
      title: 'D',
      sources: Object.fromEntries(
        Object.entries(ALL).filter(([id]) => JSON.stringify(widgets).includes(`"${id}"`)),
      ),
      widgets: widgets.map((w, i) => ({ x: 0, y: i * 2, w: 12, h: 2, ...(w as object) })),
    });
  const list = {
    id: 'list',
    type: 'list',
    data: { source: 'inc' },
    props: { label: 'Incidents', title: 'name' },
  };
  const table = {
    id: 'table',
    type: 'table',
    data: { source: 'same' },
    props: { label: 'Incidents', columns: [{ field: 'name', label: 'Name' }] },
  };
  const count = {
    id: 'count',
    type: 'stat',
    data: { source: 'inc', reduce: 'count' },
    props: { label: 'Incidents' },
  };
  const perDay = (id: string, type: string, by: string) => ({
    id,
    type,
    data: { source: 'inc', bucket: { field: 'started_at', by }, reduce: 'count' },
    props: { label: 'Per day', x: by, series: [{ field: 'count', label: 'Incidents' }] },
  });

  it('finds a list and a table of the same items, even through two sources making one call', () => {
    expect(duplicateViews(spec([list, table])).map((d) => d.second)).toEqual(['table']);
  });
  it('finds the same series drawn twice, whatever the bucket size', () => {
    expect(duplicateViews(spec([perDay('a', 'line', 'day'), perDay('b', 'bar', 'week')]))).toHaveLength(1);
  });
  it('keeps different data: a count, its items, a series and a comparison', () => {
    const compare = {
      id: 'cmp',
      type: 'line',
      data: {
        merge: [
          { source: 'inc', time: 'started_at' },
          { source: 'issues', time: 'createdAt' },
        ],
        bucket: { field: 'time', by: 'day' },
        groupBy: '_source',
        reduce: 'count',
      },
      props: { label: 'Incidents vs issues', x: 'day', group: { by: '_source', y: 'count' } },
    };
    const filtered = { ...count, id: 'open', data: { ...count.data, filter: { status: 'started' } } };
    expect(duplicateViews(spec([list, count, filtered, perDay('a', 'line', 'day'), compare]))).toEqual([]);
  });
  it('allows a second view the user asked for', () => {
    expect(duplicateViews(spec([list, { ...table, repeat: true }]))).toEqual([]);
  });
  it('refuses a proposal that repeats data, and a change only for the widgets it touches', async () => {
    const s = spec([list, table]);
    await expect(builder.preview({ projectId, spec: s })).rejects.toThrow(/shows the same data as list/);
    const ok = spec([list, { ...table, repeat: true }]);
    await builder.build({ projectId, spec: ok });
    // An unrelated change goes through; adding another repeat doesn't.
    await expect(
      builder.previewChange({ projectId, dashboardId: 'd', title: 'Renamed' }),
    ).resolves.toBeTruthy();
    await expect(
      builder.previewChange({
        projectId,
        dashboardId: 'd',
        add: [{ ...list, id: 'again', x: 0, y: 10, w: 12, h: 2 }],
      } as never),
    ).rejects.toThrow(/again: shows the same data/);
  });
});

describe('comparisons (UF-017)', () => {
  const data = (id: string, what: string, label: string, rows: Record<string, unknown>[]) => ({
    id,
    what,
    label,
    source: { server: 's', tool: what, args: {}, read: { from: 'structured' as const, path: '$' } },
    rows,
    fields: sampledFields(rows),
  });
  const incidents = data(
    'incidents',
    'incidents incident',
    'Incidents',
    (RESULTS.incidents as { data: [] }).data,
  );
  const issues = data(
    'issues',
    'list_issues issue',
    'Issues',
    (RESULTS.list_issues as { issues: [] }).issues,
  );
  const deploys = data('deploys', 'list_deployments deployment', 'Deployments', [
    { id: 'a', createdAt: day(1), state: 'READY' },
    { id: 'b', createdAt: day(2), state: 'ERROR' },
  ]);
  const emails = data('emails', 'list_emails email', 'Emails', [
    { to: 'a@example.com', created_at: day(1), status: 'sent' },
    { to: 'b@example.com', created_at: day(1), status: 'bounced' },
    { to: 'c@example.com', created_at: day(2), status: 'sent' },
  ]);

  it('suggests the pairs that make sense, and none for unrelated data', () => {
    const titles = suggestComparisons([incidents, issues, deploys]).map((c) => c.title);
    expect(titles).toContain('Incidents vs issues per day');
    expect(titles).toContain('Deployments vs incidents per day');
    expect(suggestComparisons([emails]).map((c) => c.title)).toEqual(['Emails per day by status']);
  });

  it('compares one source’s own opened and closed times', () => {
    const c = suggestComparisons([issues]).find((x) => /opened vs closed/.test(x.title))!;
    expect(c.widget.data).toMatchObject({
      merge: [
        { source: 'issues', time: 'createdAt', as: 'opened' },
        { source: 'issues', time: 'completedAt', as: 'closed' },
      ],
    });
    const rows = transform(c.widget.data as WidgetData, { issues: issues.rows }).rows;
    const closed = rows.filter((r) => r._source === 'closed').map((r) => r.count);
    const opened = rows.filter((r) => r._source === 'opened').map((r) => r.count);
    // Every day for both lines, quiet days as zero.
    expect(opened).toEqual([1, 1, 0, 1, 0]);
    expect(closed).toEqual([0, 1, 0, 0, 1]);
  });

  it('a comparison widget is a valid spec widget the builder can sample', async () => {
    const survey = await builder.survey({
      projectId,
      servers: [{ server: 'uptime' }, { server: 'tracker' }],
    });
    expect(survey.comparisons.map((c) => c.title)).toContain('Incidents vs issues per day');
    const spec = specFrom(survey);
    const plan = await builder.preview({ projectId, spec });
    const cmp = spec.widgets.find(
      (w) => 'label' in w.props && w.props.label === 'Incidents vs issues per day',
    )!;
    const sources = new Set(plan.results[cmp.id]!.rows.map((r) => r._source));
    expect([...sources].sort()).toEqual(['incidents', 'issues']);
  });

  it('refuses a merge that names one source twice without telling them apart', () => {
    expect(() =>
      parseDashboardSpec({
        version: 1,
        id: 'x',
        title: 'x',
        sources: { a: { server: 's', tool: 't', read: { from: 'structured', path: '$' } } },
        widgets: [
          {
            id: 'w',
            type: 'line',
            x: 0,
            y: 0,
            w: 12,
            h: 2,
            data: {
              merge: [
                { source: 'a', time: 'x' },
                { source: 'a', time: 'y' },
              ],
            },
            props: { label: 'x', x: 'time', group: { by: '_source', y: 'count' } },
          },
        ],
      }),
    ).toThrow(/its own name/);
  });
});

describe('reading a survey sample', () => {
  it('finds the rows inside an object, and in JSON text', () => {
    expect(
      rowsFromRaw({ text: '', structured: { data: [{ a: 1 }, { a: 2 }], meta: {} } }, 't'),
    ).toMatchObject({
      read: { from: 'structured', path: '$.data[*]' },
      rows: [{ a: 1 }, { a: 2 }],
    });
    expect(rowsFromRaw({ text: '[{"a":1}]' }, 't')).toMatchObject({ read: { from: 'text-json', path: '$' } });
    expect(rowsFromRaw({ text: 'plain words' }, 't')).toBeNull();
  });
  it('names topics and uses', () => {
    expect(topicsOf(['list_deployments', 'get_deployment', 'deployment_logs'])).toEqual({
      list_deployments: 'deployment',
      get_deployment: 'deployment',
      deployment_logs: 'deployment',
    });
    expect(toolUse({ name: 'documentation', annotations: ro })).toBe('reference');
    expect(toolUse({ name: 'redeploy' })).toBe('skip');
  });
  it('names a chart after what its tool reads, in its own words', () => {
    expect(phraseOf('list_deploys')).toBe('Deploys');
    expect(phraseOf('daily_metrics')).toBe('Daily metrics');
    expect(phraseOf('error_budget')).toBe('Error budget');
    expect(phraseOf('service_status')).toBe('Service status');
    expect(phraseOf('query_help')).toBe('Query help');
  });
  it('suggests a stat for one number and a line for a series', () => {
    expect(suggestView('u', 'Uptime', [{ availability: 99.9 }])?.widget.type).toBe('stat');
    const series = [1, 2, 3].map((d) => ({ at: day(d), ms: d * 10 }));
    expect(suggestView('r', 'Response times', series)?.widget.type).toBe('line');
  });
});

describe('a new dashboard shows data at once (UF-018)', () => {
  const spec = {
    version: 1,
    id: 'incidents',
    title: 'Incidents',
    sources: {
      inc: { server: 'uptime', tool: 'incidents', read: { from: 'structured', path: '$.data[*]' } },
    },
    widgets: [
      {
        id: 'latest',
        type: 'list',
        x: 0,
        y: 0,
        w: 12,
        h: 2,
        data: { source: 'inc' },
        props: { label: 'Latest incidents', title: 'name' },
      },
    ],
  };

  it('shows the rows its card was drawn from, then refreshes in the background', async () => {
    const refreshed: string[] = [];
    const b = createDashboardBuilder({
      dashboards: {
        ...dashboards,
        refresh: async (input) => {
          refreshed.push(input.dashboardId);
          return dashboards.get(input);
        },
      },
      files: {
        get: (p, id) => core.dashboardFiles.get(p!, id),
        save: (p, s) => core.dashboardFiles.save(p!, s),
      },
      now: () => Date.UTC(2026, 10, 6),
    });
    await b.preview({ projectId, spec });
    expect(called).toEqual(['incidents']);
    await b.build({ projectId, spec });
    // No second call: the sampled rows are on the dashboard, dated when they were sampled.
    expect(called).toEqual(['incidents']);
    const view = await dashboards.get({ projectId, dashboardId: 'incidents' });
    expect(view.results.latest?.rows.map((r) => r.name)).toEqual(['api down', 'api slow', 'site 502']);
    expect(view.results.latest?.updatedAt).toBe(Date.UTC(2026, 10, 6));
    expect(refreshed).toEqual(['incidents']);
  });

  it('without a preview it still refreshes at once instead of waiting for the next tick', async () => {
    await builder.build({ projectId, spec: { ...spec, id: 'other' } });
    await new Promise((r) => setTimeout(r, 20));
    const view = await dashboards.get({ projectId, dashboardId: 'other' });
    expect(view.results.latest?.rows).toHaveLength(3);
  });
});
