/**
 * The plain-browser preview's dashboards (no engine): one dashboard over a sample deploy
 * server, drawn with the widget catalog's example rows, and that server's tools.
 */
import {
  parseDashboardSpec,
  widgetCatalogEntry,
  type DashboardSpec,
  type WidgetKind,
  type WidgetResult,
} from '@strukt/shared/browser';
import type { DashboardTool, DashboardServer } from '@strukt/ui-kit/builder';

const rows = (kind: WidgetKind) => widgetCatalogEntry(kind).example.rows;

export const SAMPLE_SPEC: DashboardSpec = parseDashboardSpec({
  version: 1,
  id: 'deploys',
  title: 'Deploys',
  vars: { range: '14d', target: '' },
  controls: [
    { kind: 'range', var: 'range', options: ['24h', '7d', '14d', '30d'] },
    {
      kind: 'filter',
      var: 'target',
      label: 'Target',
      options: [
        { value: 'production', label: 'Production' },
        { value: 'preview', label: 'Preview' },
      ],
    },
  ],
  sources: {
    deploys: {
      server: 'deploy-host',
      tool: 'list_deployments',
      args: { since: '{{now-var.range}}', target: '{{var.target}}', limit: 100 },
      read: { from: 'structured', path: '$.deployments[*]' },
      link: 'url',
    },
    monitors: {
      server: 'uptime',
      tool: 'list_monitors',
      read: { from: 'text-json', path: '$.monitors[*]' },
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
      props: { label: 'Deploys', previous: 'before', good: 'high', spark: 'perDay' },
    },
    {
      id: 'monitors',
      type: 'status',
      x: 3,
      y: 0,
      w: 4,
      h: 2,
      data: { source: 'monitors' },
      props: {
        label: 'Monitors',
        state: 'status',
        value: 'uptime',
        valueFormat: 'percent',
        statusMap: { up: 'ok', slow: 'warn', down: 'bad', paused: 'off' },
      },
    },
    {
      id: 'latest',
      type: 'list',
      x: 7,
      y: 0,
      w: 5,
      h: 2,
      data: { source: 'deploys', sort: { field: 'at', dir: 'desc' }, limit: 5 },
      props: { label: 'Latest deploys', title: 'name', meta: 'commit', status: 'state', time: 'at' },
    },
    {
      id: 'per-day',
      type: 'bar',
      x: 0,
      y: 2,
      w: 12,
      h: 2,
      data: { source: 'deploys', bucket: { field: 'at', by: 'day' }, reduce: 'count' },
      props: { label: 'Deploys per day', x: 'day', series: [{ field: 'count', label: 'Deploys' }] },
    },
  ],
});

const SAMPLE_ROWS: Record<string, WidgetResult> = {
  total: { rows: rows('stat'), updatedAt: Date.now() - 120_000 },
  monitors: { rows: rows('status'), updatedAt: Date.now() - 120_000 },
  latest: { rows: rows('list'), updatedAt: Date.now() - 120_000 },
  'per-day': { rows: rows('bar'), updatedAt: Date.now() - 120_000 },
};

/**
 * Home's sample app dashboard (D18.9): deploys of two projects, each read through its own
 * server, and tickets from a server added for the app.
 */
export const SAMPLE_APP_SPEC: DashboardSpec = parseDashboardSpec({
  version: 1,
  id: 'production',
  title: 'Production, all projects',
  sources: {
    web: {
      project: 'web',
      server: 'deploy-host',
      tool: 'list_deployments',
      args: { since: '{{now-7d}}' },
      read: { from: 'structured', path: '$.deployments[*]' },
      link: 'url',
    },
    api: {
      project: 'api',
      server: 'deploy-host-api',
      tool: 'list_deployments',
      args: { since: '{{now-7d}}' },
      read: { from: 'structured', path: '$.deployments[*]' },
    },
    tickets: {
      server: 'tickets',
      tool: 'search_tickets',
      args: { status: 'open' },
      read: { from: 'text-json', path: '$.tickets[*]' },
    },
  },
  widgets: [
    {
      id: 'web-deploys',
      type: 'stat',
      x: 0,
      y: 0,
      w: 4,
      h: 1,
      data: { source: 'web', reduce: 'count' },
      props: { label: 'web deploys, 7 days', previous: 'before', good: 'high', spark: 'perDay' },
    },
    {
      id: 'api-deploys',
      type: 'stat',
      x: 4,
      y: 0,
      w: 4,
      h: 1,
      data: { source: 'api', reduce: 'count' },
      props: { label: 'api deploys, 7 days', previous: 'before', good: 'high', spark: 'perDay' },
    },
    {
      id: 'tickets',
      type: 'stat',
      x: 8,
      y: 0,
      w: 4,
      h: 1,
      data: { source: 'tickets', reduce: 'count' },
      props: { label: 'Support tickets waiting', previous: 'before', good: 'low', spark: 'perDay' },
    },
    {
      id: 'latest',
      type: 'list',
      x: 0,
      y: 1,
      w: 12,
      h: 2,
      data: { source: 'web', sort: { field: 'at', dir: 'desc' }, limit: 5 },
      props: { label: 'Latest web deploys', title: 'name', meta: 'commit', status: 'state', time: 'at' },
    },
  ],
});

const SAMPLE_APP_ROWS: Record<string, WidgetResult> = {
  'web-deploys': { rows: rows('stat'), updatedAt: Date.now() - 60_000 },
  'api-deploys': { rows: rows('stat'), updatedAt: Date.now() - 60_000 },
  tickets: { rows: rows('stat'), updatedAt: Date.now() - 60_000 },
  latest: { rows: rows('list'), updatedAt: Date.now() - 60_000 },
};

/** Days a range covers in the sample: "14d" → 14, "24h" → 1. */
const daysIn = (range: unknown): number => {
  const m = /^(\d+)([hd])$/.exec(String(range ?? ''));
  if (!m) return 7;
  const n = Number(m[1]);
  return m[2] === 'd' ? Math.max(1, Math.min(n, 90)) : Math.max(1, Math.ceil(n / 24));
};

/**
 * Deploys per day over the range, ending on the example's last day, so the chart always shows
 * as many days as the range you picked.
 */
export function samplePerDay(range: unknown): WidgetResult['rows'] {
  const example = rows('bar');
  const last = Date.parse(String(example.at(-1)?.day));
  const n = daysIn(range);
  return Array.from({ length: n }, (_, i) => ({
    day: new Date(last - (n - 1 - i) * 86_400_000).toISOString(),
    count: Number(example[i % example.length]?.count ?? 0),
  }));
}

/** The sample's rows, following the range and filter bar's values. */
export function sampleResults(
  dashboardId: string,
  vars: Record<string, unknown> = {},
): Record<string, WidgetResult> {
  if (dashboardId === SAMPLE_APP_SPEC.id) return SAMPLE_APP_ROWS;
  if (Object.hasOwn(SAMPLE_GENERATED, dashboardId)) return SAMPLE_GENERATED[dashboardId]!;
  if (dashboardId !== SAMPLE_SPEC.id) return {};
  const range = vars.range ?? SAMPLE_SPEC.vars.range;
  return { ...SAMPLE_ROWS, 'per-day': { ...SAMPLE_ROWS['per-day']!, rows: samplePerDay(range) } };
}

export const SAMPLE_SERVERS: DashboardServer[] = [
  { id: 'deploy-host', displayName: 'Deploy host', usable: true },
  { id: 'uptime', displayName: 'Uptime monitor', usable: true },
  { id: 'tracker', displayName: 'Tracker', usable: true },
];

/** Home's servers in the preview: one added for the app, and one of each of two projects. */
export const SAMPLE_APP_SERVERS: DashboardServer[] = [
  { id: 'tickets', displayName: 'Tickets', usable: true },
  { id: 'deploy-host', displayName: 'Deploy host', usable: true, project: 'web', projectName: 'web' },
  { id: 'uptime', displayName: 'Uptime monitor', usable: true, project: 'web', projectName: 'web' },
  { id: 'deploy-host-api', displayName: 'Deploy host', usable: true, project: 'api', projectName: 'api' },
];

export const SAMPLE_TOOLS: Record<string, DashboardTool[]> = {
  'deploy-host': [
    {
      name: 'list_deployments',
      description: 'Lists deployments, newest first.',
      annotations: { readOnlyHint: true },
      outputSchema: { type: 'object' },
    },
    { name: 'get_deployment', description: 'One deployment.', annotations: { readOnlyHint: true } },
    { name: 'redeploy', description: 'Starts a deployment again.', annotations: { destructiveHint: false } },
    {
      name: 'delete_deployment',
      description: 'Deletes a deployment.',
      annotations: { destructiveHint: true },
    },
  ],
  'deploy-host-api': [
    {
      name: 'list_deployments',
      description: 'Lists deployments, newest first.',
      annotations: { readOnlyHint: true },
      outputSchema: { type: 'object' },
    },
    { name: 'redeploy', description: 'Starts a deployment again.' },
  ],
  tickets: [
    { name: 'search_tickets', description: 'Finds tickets.', annotations: { readOnlyHint: true } },
    { name: 'close_ticket', description: 'Closes a ticket.', annotations: { destructiveHint: true } },
  ],
  uptime: [
    { name: 'list_monitors', description: 'Monitors with their state.', annotations: { readOnlyHint: true } },
    { name: 'pause_monitor', description: 'Pauses a monitor.' },
  ],
  tracker: [
    { name: 'list_issues', description: 'Issues with their state.', annotations: { readOnlyHint: true } },
    { name: 'update_issue', description: 'Changes an issue.' },
  ],
};

// ---------- generated dashboards, as the builder makes them ----------

const DAY = 86_400_000;
/** The preview's days end on the catalog examples' last day, so ages read the same. */
const LAST_DAY = Date.UTC(2026, 10, 9);
const dayIso = (i: number, n: number) => new Date(LAST_DAY - (n - 1 - i) * DAY).toISOString();
const perDay = (values: number[]) => values.map((count, i) => ({ day: dayIso(i, values.length), count }));
const fresh = (rows: WidgetResult['rows']): WidgetResult => ({ rows, updatedAt: Date.now() - 60_000 });

/** A tracker's issues: one view per piece of data, and one comparison of its own (opened vs closed). */
export const SAMPLE_ISSUES_SPEC: DashboardSpec = parseDashboardSpec({
  version: 1,
  id: 'issues',
  title: 'Issues',
  description: 'Open work in the tracker, and how fast it moves.',
  sources: {
    issues: {
      server: 'tracker',
      tool: 'list_issues',
      args: { project: 'web', updatedAt: '{{now-14d}}' },
      read: { from: 'structured', path: '$.issues[*]' },
      link: 'url',
    },
  },
  widgets: [
    {
      id: 'open',
      type: 'stat',
      x: 0,
      y: 0,
      w: 3,
      h: 1,
      data: { source: 'issues', filter: { state: { in: ['Todo', 'In Progress'] } }, reduce: 'count' },
      props: { label: 'Open issues', good: 'low' },
    },
    {
      id: 'by-state',
      type: 'bar',
      x: 3,
      y: 0,
      w: 4,
      h: 2,
      data: { source: 'issues', groupBy: 'state', reduce: 'count', sort: { field: 'count', dir: 'desc' } },
      props: {
        label: 'Issues by state',
        x: 'state',
        horizontal: true,
        series: [{ field: 'count', label: 'Issues' }],
      },
    },
    {
      id: 'latest',
      type: 'list',
      x: 7,
      y: 0,
      w: 5,
      h: 2,
      data: { source: 'issues', sort: { field: 'updatedAt', dir: 'desc' }, limit: 6 },
      props: {
        label: 'Recently updated',
        title: 'title',
        meta: 'identifier',
        status: 'state',
        time: 'updatedAt',
        statusMap: { Todo: 'off', 'In Progress': 'run', Done: 'ok', Canceled: 'off' },
      },
    },
    {
      id: 'opened-closed',
      type: 'line',
      x: 0,
      y: 2,
      w: 12,
      h: 2,
      data: {
        merge: [
          { source: 'issues', time: 'createdAt', as: 'opened' },
          { source: 'issues', time: 'completedAt', as: 'closed' },
        ],
        bucket: { field: 'time', by: 'day' },
        groupBy: '_source',
        reduce: 'count',
      },
      props: {
        label: 'Opened vs closed per day',
        x: 'day',
        group: { by: '_source', y: 'count', labels: { opened: 'Opened', closed: 'Closed' } },
        markers: true,
      },
    },
  ],
});

const OPENED = [3, 5, 2, 4, 6, 1, 0, 4, 7, 3, 5, 2, 1, 4];
const CLOSED = [1, 2, 4, 3, 2, 3, 0, 1, 5, 6, 2, 4, 2, 3];
const ISSUE_ROWS: Record<string, WidgetResult> = {
  open: fresh([{ value: 23, count: 23 }]),
  'by-state': fresh([
    { state: 'Todo', count: 14 },
    { state: 'In Progress', count: 9 },
    { state: 'Done', count: 31 },
    { state: 'Canceled', count: 3 },
  ]),
  latest: fresh(
    [
      ['WEB-412', 'Yearly price shown as monthly on the plans page', 'In Progress', 1],
      ['WEB-409', 'Waitlist form drops the referral code', 'Todo', 3],
      ['WEB-401', 'Touch drag between columns on the board', 'Done', 5],
      ['WEB-398', 'Footer links open in the same tab', 'Todo', 9],
    ].map(([identifier, title, state, h]) => ({
      identifier,
      title,
      state,
      updatedAt: new Date(LAST_DAY - Number(h) * 3_600_000).toISOString(),
      _link: `https://example.com/issue/${String(identifier)}`,
    })),
  ),
  'opened-closed': fresh(
    OPENED.flatMap((o, i) => [
      { day: dayIso(i, OPENED.length), _source: 'opened', count: o },
      { day: dayIso(i, OPENED.length), _source: 'closed', count: CLOSED[i]! },
    ]),
  ),
};

/** An uptime service: monitors, incidents, on-call and status pages, each shown once. */
export const SAMPLE_UPTIME_SPEC: DashboardSpec = parseDashboardSpec({
  version: 1,
  id: 'uptime',
  title: 'Uptime and incidents',
  sources: {
    monitors: {
      server: 'uptime',
      tool: 'list_monitors',
      read: { from: 'structured', path: '$.monitors[*]' },
    },
    incidents: {
      server: 'uptime',
      tool: 'list_incidents',
      args: { from: '{{now-14d}}' },
      read: { from: 'structured', path: '$.incidents[*]' },
      link: 'url',
    },
    response: {
      server: 'uptime',
      tool: 'monitor_response_times',
      args: { monitor: 'example.com', from: '{{now-14d}}' },
      read: { from: 'structured', path: '$.days[*]' },
    },
    oncall: {
      server: 'uptime',
      tool: 'list_on_call',
      read: { from: 'structured', path: '$.on_call[*]' },
    },
  },
  widgets: [
    { id: 'monitors-head', type: 'section', x: 0, y: 0, w: 12, h: 1, props: { title: 'Monitors' } },
    {
      id: 'down',
      type: 'stat',
      x: 0,
      y: 1,
      w: 3,
      h: 1,
      data: { source: 'monitors', filter: { status: 'down' }, reduce: 'count' },
      props: { label: 'Monitors down', good: 'low' },
    },
    {
      id: 'on-call',
      type: 'list',
      x: 0,
      y: 2,
      w: 3,
      h: 1,
      data: { source: 'oncall', limit: 1 },
      props: { label: 'On call now', title: 'name', meta: 'until' },
    },
    {
      id: 'monitors',
      type: 'status',
      x: 3,
      y: 1,
      w: 4,
      h: 2,
      data: { source: 'monitors' },
      props: {
        label: 'Monitors',
        name: 'name',
        state: 'status',
        value: 'availability',
        valueFormat: 'percent',
      },
    },
    {
      id: 'response',
      type: 'line',
      x: 7,
      y: 1,
      w: 5,
      h: 2,
      data: { source: 'response' },
      props: {
        label: 'example.com response time, p50',
        x: 'day',
        series: [{ field: 'ms', label: 'p50' }],
        yFormat: 'duration',
        area: true,
      },
    },
    { id: 'incidents-head', type: 'section', x: 0, y: 3, w: 12, h: 1, props: { title: 'Incidents' } },
    {
      id: 'per-day',
      type: 'bar',
      x: 0,
      y: 4,
      w: 7,
      h: 2,
      data: { source: 'incidents', bucket: { field: 'started_at', by: 'day' }, reduce: 'count' },
      props: { label: 'Incidents per day', x: 'day', series: [{ field: 'count', label: 'Incidents' }] },
    },
    {
      id: 'recent',
      type: 'list',
      x: 7,
      y: 4,
      w: 5,
      h: 2,
      data: { source: 'incidents', sort: { field: 'started_at', dir: 'desc' }, limit: 5 },
      props: {
        label: 'Latest incidents',
        title: 'name',
        meta: 'cause',
        status: 'status',
        time: 'started_at',
      },
    },
  ],
});

const RESPONSE = [182, 176, 190, 240, 205, 188, 179, 171, 260, 312, 214, 196, 185, 180];
const UPTIME_ROWS: Record<string, WidgetResult> = {
  down: fresh([{ value: 1 }]),
  'on-call': fresh([{ name: 'Sam Rivera', until: 'Primary until Fri 09:00' }]),
  monitors: fresh([
    { name: 'example.com', status: 'up', availability: 99.98 },
    { name: 'api.example.com', status: 'down', availability: 98.12 },
    { name: 'status.example.com', status: 'up', availability: 100 },
    { name: 'Nightly backup', status: 'paused' },
  ]),
  response: fresh(RESPONSE.map((ms, i) => ({ day: dayIso(i, RESPONSE.length), ms }))),
  'per-day': fresh(perDay([0, 1, 0, 0, 2, 0, 1, 0, 3, 1, 0, 0, 1, 0])),
  recent: fresh(
    [
      ['api.example.com is down', 'Connection timeout', 'started', 2],
      ['api.example.com is slow', 'Response over 2 s', 'resolved', 30],
      ['Nightly backup missed a heartbeat', 'No heartbeat in 25 h', 'resolved', 52],
      ['example.com returned 502', 'Status 502', 'resolved', 140],
    ].map(([name, cause, status, h]) => ({
      name,
      cause,
      status,
      started_at: new Date(LAST_DAY - Number(h) * 3_600_000).toISOString(),
    })),
  ),
};

/** Two services on one time axis: incidents against issues opened. */
export const SAMPLE_COMPARE_SPEC: DashboardSpec = parseDashboardSpec({
  version: 1,
  id: 'incidents-vs-issues',
  title: 'Incidents vs issues',
  sources: {
    incidents: {
      server: 'uptime',
      tool: 'list_incidents',
      args: { from: '{{now-14d}}' },
      read: { from: 'structured', path: '$.incidents[*]' },
    },
    issues: {
      server: 'tracker',
      tool: 'list_issues',
      args: { project: 'web', createdAt: '{{now-14d}}' },
      read: { from: 'structured', path: '$.issues[*]' },
    },
  },
  widgets: [
    {
      id: 'compare-line',
      type: 'line',
      x: 0,
      y: 0,
      w: 8,
      h: 3,
      data: {
        merge: [
          { source: 'incidents', time: 'started_at' },
          { source: 'issues', time: 'createdAt' },
        ],
        bucket: { field: 'time', by: 'day' },
        groupBy: '_source',
        reduce: 'count',
      },
      props: {
        label: 'Incidents vs issues opened, per day',
        x: 'day',
        group: { by: '_source', y: 'count', labels: { incidents: 'Incidents', issues: 'Issues opened' } },
        markers: true,
      },
    },
    {
      id: 'compare-bar',
      type: 'bar',
      x: 8,
      y: 0,
      w: 4,
      h: 3,
      data: {
        merge: [
          { source: 'issues', time: 'createdAt', as: 'opened' },
          { source: 'issues', time: 'completedAt', as: 'closed' },
        ],
        bucket: { field: 'time', by: 'week' },
        groupBy: '_source',
        reduce: 'count',
      },
      props: {
        label: 'Issues opened vs closed per week',
        x: 'week',
        stacked: false,
        group: { by: '_source', y: 'count', labels: { opened: 'Opened', closed: 'Closed' } },
      },
    },
  ],
});

const INCIDENTS = [0, 1, 0, 0, 2, 0, 1, 0, 3, 1, 0, 0, 1, 0];
const weekOf = (i: number) => (i < 7 ? 0 : 1);
const COMPARE_ROWS: Record<string, WidgetResult> = {
  'compare-line': fresh(
    OPENED.flatMap((o, i) => [
      { day: dayIso(i, OPENED.length), _source: 'incidents', count: INCIDENTS[i]! },
      { day: dayIso(i, OPENED.length), _source: 'issues', count: o },
    ]),
  ),
  'compare-bar': fresh(
    [0, 1].flatMap((wk) => [
      {
        week: dayIso(wk * 7, 14),
        _source: 'opened',
        count: OPENED.filter((_, i) => weekOf(i) === wk).reduce((a, b) => a + b, 0),
      },
      {
        week: dayIso(wk * 7, 14),
        _source: 'closed',
        count: CLOSED.filter((_, i) => weekOf(i) === wk).reduce((a, b) => a + b, 0),
      },
    ]),
  ),
};

/** Every generated sample's rows, by dashboard id. */
export const SAMPLE_GENERATED: Record<string, Record<string, WidgetResult>> = {
  [SAMPLE_ISSUES_SPEC.id]: ISSUE_ROWS,
  [SAMPLE_UPTIME_SPEC.id]: UPTIME_ROWS,
  [SAMPLE_COMPARE_SPEC.id]: COMPARE_ROWS,
};
