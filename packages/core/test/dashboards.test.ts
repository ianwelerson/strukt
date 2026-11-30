import { calls, dashboardSources, openDatabase, type Database } from '@strukt/db';
import { createFakeSmallModel } from '@strukt/providers/testing';
import { parseDashboardWidget, type DashboardSource, type WidgetData } from '@strukt/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  bucketStart,
  createCalls,
  createDashboards,
  errorBackoffMs,
  expandArgs,
  folderSpecSource,
  matchPattern,
  vmPatternRunner,
  memorySpecSource,
  readResult,
  refusalOf,
  rowsFromModel,
  selectPath,
  shapeRows,
  smallModelReader,
  transform,
  type McpCaller,
  type McpToolInfo,
} from '../src';

// ---------- templates ----------

describe('dashboard templates', () => {
  const now = Date.UTC(2026, 10, 6, 12, 0, 0);
  const env = (name: string) =>
    name.toLowerCase() === 'main' ? { name: 'Main', url: 'https://example.com', branch: 'main' } : null;

  it('fills in now, offsets, vars and environment values', () => {
    const out = expandArgs(
      {
        since: '{{now-7d}}',
        until: '{{ now }}',
        later: '{{now+2h}}',
        limit: '{{var.limit}}',
        q: 'project:{{var.project}} on {{env.Main.branch}}',
        site: '{{env.Main.url}}',
        nested: [{ at: '{{now-30m}}' }],
        n: 5,
      },
      { now, vars: { limit: 50, project: 'web' }, env },
    );
    expect(out).toEqual({
      since: '2026-10-30T12:00:00.000Z',
      until: '2026-11-06T12:00:00.000Z',
      later: '2026-11-06T14:00:00.000Z',
      limit: 50,
      q: 'project:web on main',
      site: 'https://example.com',
      nested: [{ at: '2026-11-06T11:30:00.000Z' }],
      n: 5,
    });
  });

  it('keeps time templates as written for the call identity', () => {
    expect(
      expandArgs({ since: '{{now-7d}}', p: '{{var.p}}' }, { now, vars: { p: 'x' }, keepTime: true }),
    ).toEqual({
      since: '{{now-7d}}',
      p: 'x',
    });
  });

  it('says plainly what is missing', () => {
    expect(() => expandArgs({ a: '{{var.nope}}' }, { now, vars: {} })).toThrow('no var named nope');
    expect(() => expandArgs({ a: '{{env.Main.url}}' }, { now, vars: {} })).toThrow('needs a project');
    expect(() => expandArgs({ a: '{{env.Staging.url}}' }, { now, vars: {}, env })).toThrow(
      'no environment called Staging',
    );
  });
});

// ---------- reading ----------

describe('reading rules', () => {
  it('structured: reads rows at a path', () => {
    const structured = { deployments: [{ id: 1 }, { id: 2 }], meta: { total: 2 } };
    expect(
      readResult({ from: 'structured', path: '$.deployments[*]' }, { text: '', structured }, 't'),
    ).toEqual({
      ok: true,
      rows: [{ id: 1 }, { id: 2 }],
      truncated: false,
    });
    expect(
      readResult({ from: 'structured', path: '$.deployments' }, { text: '', structured }, 't'),
    ).toMatchObject({
      rows: [{ id: 1 }, { id: 2 }],
    });
    expect(readResult({ from: 'structured', path: '$.meta' }, { text: '', structured }, 't')).toMatchObject({
      rows: [{ total: 2 }],
    });
    expect(
      readResult({ from: 'structured', path: '$.meta.total' }, { text: '', structured }, 't'),
    ).toMatchObject({
      rows: [{ value: 2 }],
    });
    expect(
      readResult({ from: 'structured', path: '$.deployments[1]' }, { text: '', structured }, 't'),
    ).toMatchObject({
      rows: [{ id: 2 }],
    });
    expect(readResult({ from: 'structured', path: '$.nope' }, { text: '', structured }, 't')).toEqual({
      ok: false,
      error: 'The result has nothing at $.nope.',
    });
    expect(readResult({ from: 'structured', path: '$' }, { text: '[]' }, 'list_x')).toEqual({
      ok: false,
      error: 'list_x returned no structured result.',
    });
  });

  it('selectPath spreads nested arrays', () => {
    expect(selectPath({ a: [{ b: [1, 2] }, { b: [3] }] }, '$.a[*].b[*]')).toEqual([1, 2, 3]);
  });

  it('text-json: parses the text, or its first part that is JSON', () => {
    expect(
      readResult({ from: 'text-json', path: '$.items' }, { text: '{"items":[{"a":1}]}' }, 't'),
    ).toMatchObject({
      ok: true,
      rows: [{ a: 1 }],
    });
    expect(
      readResult({ from: 'text-json', path: '$' }, { text: 'Here you go\n\n[{"a":2}]' }, 't'),
    ).toMatchObject({
      rows: [{ a: 2 }],
    });
    expect(readResult({ from: 'text-json', path: '$' }, { text: 'no json here' }, 'stats')).toEqual({
      ok: false,
      error: "stats didn't return JSON.",
    });
  });

  it('text-pattern: each match is a row of its named groups', () => {
    const text = '- delivered: 1204\n- bounced: 12\nnoise\n- opened: 640';
    expect(
      readResult(
        { from: 'text-pattern', pattern: '^- (?<metric>\\w+): (?<value>[\\d.]+)$' },
        { text },
        't',
        vmPatternRunner,
      ),
    ).toEqual({
      ok: true,
      rows: [
        { metric: 'delivered', value: '1204' },
        { metric: 'bounced', value: '12' },
        { metric: 'opened', value: '640' },
      ],
      truncated: false,
    });
    expect(matchPattern('nothing', '^(?<v>\\d+)$')).toEqual({
      ok: false,
      error: 'The result no longer matches the pattern.',
    });
  });

  it('text-pattern: a pattern that runs too long is stopped', () => {
    const out = matchPattern(`${'a'.repeat(40)}!`, '^(?<v>(a+)+)$', 50);
    expect(out).toEqual({ ok: false, error: 'The pattern took too long over the result.' });
  });

  it('model: left to the engine, which reads it with AI', () => {
    const out = readResult({ from: 'model', fields: ['value'] }, { text: 'x' }, 't');
    expect(out.ok).toBe(false);
    expect(!out.ok && out.error).toContain('only the dashboard engine');
  });

  it('caps rows', () => {
    const structured = Array.from({ length: 1200 }, (_, i) => ({ i }));
    const out = readResult({ from: 'structured', path: '$' }, { text: '', structured }, 't');
    expect(out.ok && out.rows.length).toBe(1000);
    expect(out.ok && out.truncated).toBe(true);
  });

  it('renames fields and keeps only http(s) links', () => {
    const source = {
      server: 's',
      tool: 't',
      args: {},
      read: { from: 'structured', path: '$' },
      fields: { at: 'createdAt', branch: 'meta.branch' },
      link: 'url',
    } as DashboardSource;
    const rows = shapeRows(source, [
      {
        createdAt: 1,
        meta: { branch: 'main' },
        url: 'https://example.com/d/1',
        _link: 'javascript:alert(1)',
      },
      { createdAt: 2, url: 'javascript:alert(1)' },
      { createdAt: 3, url: 'file:///etc/passwd' },
    ]);
    expect(rows[0]).toMatchObject({ at: 1, branch: 'main', _link: 'https://example.com/d/1' });
    expect(rows[1]).not.toHaveProperty('_link');
    expect(rows[2]).not.toHaveProperty('_link');
    const templated = shapeRows({ ...source, link: 'https://example.com/items/{{id}}' }, [{ id: 'a b' }, {}]);
    expect(templated[0]!._link).toBe('https://example.com/items/a%20b');
    expect(templated[1]).not.toHaveProperty('_link');
  });
});

// ---------- transforms ----------

const at = (d: number, h = 12) => new Date(2026, 10, d, h).toISOString();
const deploys = [
  { state: 'READY', app: 'web', at: at(1), ms: 100, env: 'prod' },
  { state: 'ERROR', app: 'web', at: at(1, 15), ms: 300, env: 'prod' },
  { state: 'READY', app: 'api', at: at(3), ms: 200, env: 'staging' },
  { state: 'READY', app: 'web', at: at(4), ms: 400, env: 'prod' },
];
const run = (data: Partial<WidgetData>, extra: Record<string, unknown[]> = {}) =>
  transform({ source: 'web', ...data } as WidgetData, { web: deploys, ...extra } as never).rows;

describe('transforms', () => {
  it('filter: equals, in and ranges', () => {
    expect(run({ filter: { state: 'ERROR' } })).toHaveLength(1);
    expect(run({ filter: { app: { in: ['api', 'x'] } } })).toHaveLength(1);
    expect(run({ filter: { ms: { gte: 200, lt: 400 } } })).toHaveLength(2);
    expect(run({ filter: { ms: 100 } })).toHaveLength(1);
    expect(run({ filter: { at: { gte: new Date(2026, 10, 3).getTime() } } })).toHaveLength(2);
  });

  it('reduce: count gives value (and count) on one row, even with no rows', () => {
    expect(run({ filter: { state: 'ERROR' }, reduce: 'count' })).toEqual([{ count: 1, value: 1 }]);
    expect(run({ filter: { state: 'NONE' }, reduce: 'count' })).toEqual([{ count: 0, value: 0 }]);
  });

  it('reduce: every op', () => {
    const ops = ['sum', 'avg', 'min', 'max', 'median', 'first', 'latest'] as const;
    const [row] = run({ reduce: ops.map((op) => ({ op, field: 'ms' })) });
    expect(row).toEqual({ sum: 1000, avg: 250, min: 100, max: 400, median: 250, first: 100, latest: 400 });
    expect(run({ reduce: { op: 'count', field: 'env', as: 'n' } })).toEqual([{ n: 4 }]);
    expect(
      run({
        reduce: [
          { op: 'sum', field: 'ms' },
          { op: 'sum', field: 'state' },
        ],
      })[0],
    ).toEqual({
      sum_ms: 1000,
      sum_state: 0,
    });
  });

  it('groupBy: one row per value, with reductions or the first row and its count', () => {
    expect(run({ groupBy: 'app', reduce: 'count' })).toEqual([
      { app: 'web', count: 3, value: 3 },
      { app: 'api', count: 1, value: 1 },
    ]);
    // Latest per environment: sort newest first, then group.
    const latest = transform({ source: 'web', groupBy: 'env' } as WidgetData, {
      web: [...deploys].reverse(),
    }).rows;
    expect(latest).toEqual([
      { ...deploys[3], count: 3 },
      { ...deploys[2], count: 1 },
    ]);
  });

  it('bucket: by day oldest first, empty days filled in', () => {
    const rows = run({ bucket: { field: 'at', by: 'day' }, reduce: 'count' });
    expect(rows.map((r) => [r.day, r.count])).toEqual([
      [new Date(2026, 10, 1).toISOString(), 2],
      [new Date(2026, 10, 2).toISOString(), 0],
      [new Date(2026, 10, 3).toISOString(), 1],
      [new Date(2026, 10, 4).toISOString(), 1],
    ]);
    expect(bucketStart(new Date(2026, 10, 6, 15).getTime(), 'week')).toBe(new Date(2026, 10, 2).getTime());
    expect(bucketStart(new Date(2026, 10, 6, 15).getTime(), 'month')).toBe(new Date(2026, 10, 1).getTime());
    expect(bucketStart(new Date(2026, 10, 6, 15, 42).getTime(), 'hour')).toBe(
      new Date(2026, 10, 6, 15).getTime(),
    );
    // With a group: one row per bucket and value, every value on every day (a quiet day has no
    // median, and a count of zero), so each series runs the whole range.
    const grouped = run({
      bucket: { field: 'at', by: 'day' },
      groupBy: 'app',
      reduce: { op: 'median', field: 'ms' },
    });
    expect(grouped).toHaveLength(8);
    expect(grouped.filter((r) => r.value === null)).toHaveLength(5);
    expect(new Set(grouped.map((r) => r.app)).size).toBe(2);
  });

  it('ratio: one reduction over another, 0 to 1', () => {
    expect(
      run({ ratio: { of: { op: 'count', field: 'state' }, to: 'count', as: 'all' }, filter: { app: 'web' } }),
    ).toEqual([{ all: 1 }]);
    const [r] = transform(
      { source: 'web', ratio: { of: { op: 'sum', field: 'ok' }, to: 'count', as: 'value' } } as WidgetData,
      { web: [{ ok: 1 }, { ok: 0 }, { ok: 1 }, { ok: 1 }] },
    ).rows;
    expect(r).toEqual({ value: 0.75 });
    expect(
      transform(
        { source: 'web', ratio: { of: 'count', to: { op: 'sum', field: 'x' }, as: 'value' } } as WidgetData,
        { web: [{}] },
      ).rows,
    ).toEqual([{ value: null }]);
  });

  it('sort and limit', () => {
    expect(run({ sort: { field: 'ms', dir: 'desc' }, limit: 2 }).map((r) => r.ms)).toEqual([400, 300]);
    expect(run({ sort: { field: 'at', dir: 'asc' } }).map((r) => r.ms)).toEqual([100, 300, 200, 400]);
    expect(
      run({ groupBy: 'app', reduce: 'count', sort: { field: 'count', dir: 'asc' } }).map((r) => r.app),
    ).toEqual(['api', 'web']);
  });

  it('merge: several sources on one time axis, each row keeps its source', () => {
    const rows = transform(
      {
        merge: [
          { source: 'web', time: 'at', title: 'state' },
          { source: 'inc', time: 'started' },
        ],
      } as WidgetData,
      {
        web: deploys.slice(0, 2),
        inc: [{ started: at(1, 13), title: 'Down', _link: 'https://example.com/i/1' }],
      },
    ).rows;
    expect(rows.map((r) => [r._source, r.title])).toEqual([
      ['web', 'READY'],
      ['inc', 'Down'],
      ['web', 'ERROR'],
    ]);
    expect(rows[1]!._link).toBe('https://example.com/i/1');
  });

  it('join: adds the other source’s fields on equal keys', () => {
    const rows = run(
      { join: { source: 'apps', on: 'app', with: 'name' }, filter: { app: 'api' } },
      { apps: [{ name: 'api', owner: 'ana', state: 'other', _link: 'https://example.com/x' }] },
    );
    expect(rows).toEqual([{ ...deploys[2], name: 'api', owner: 'ana' }]);
  });

  it('the catalog examples parse as widgets', () => {
    expect(() =>
      parseDashboardWidget({
        id: 'w',
        type: 'stat',
        x: 0,
        y: 0,
        w: 3,
        h: 2,
        data: { source: 'web', reduce: 'count' },
        props: { label: 'Deploys' },
      }),
    ).not.toThrow();
  });
});

// ---------- the engine ----------

const READ: McpToolInfo['annotations'] = { readOnlyHint: true };

function fakeMcp() {
  const tools: Record<string, McpToolInfo[]> = {
    hosting: [
      { name: 'list_deployments', annotations: READ, inputSchema: { type: 'object' } },
      { name: 'delete_deployment', annotations: { readOnlyHint: true, destructiveHint: true } },
      { name: 'redeploy', annotations: { readOnlyHint: false } },
      { name: 'unmarked' },
    ],
    status: [{ name: 'monitors', annotations: READ }],
  };
  const log: { server: string; tool: string; args: Record<string, unknown> }[] = [];
  let fail: string | null = null;
  let result: unknown = { deployments: deploys };
  const caller: McpCaller = {
    server: (_p, id) =>
      tools[id] ? { key: id, displayName: id === 'hosting' ? 'Hosting' : 'Status', enabled: true } : null,
    listTools: async (_p, id) => tools[id] ?? [],
    callTool: async (_p, server, tool, args) => {
      log.push({ server, tool, args });
      if (fail) throw new Error(fail);
      return { text: JSON.stringify(result), structured: result };
    },
  };
  return {
    caller,
    tools,
    log,
    failWith: (m: string | null) => (fail = m),
    returns: (r: unknown) => (result = r),
  };
}

const spec = (over: Record<string, unknown> = {}) => ({
  version: 1,
  id: 'deploys',
  title: 'Deploys',
  sources: {
    web: {
      server: 'hosting',
      tool: 'list_deployments',
      args: { since: '{{now-7d}}', project: '{{var.p}}' },
      read: { from: 'structured', path: '$.deployments[*]' },
      link: 'https://example.com/d/{{app}}',
    },
  },
  vars: { p: 'web' },
  widgets: [
    {
      id: 'fails',
      type: 'stat',
      x: 0,
      y: 0,
      w: 3,
      h: 2,
      data: { source: 'web', filter: { state: 'ERROR' }, reduce: 'count' },
      props: { label: 'Failed deploys' },
    },
    {
      id: 'list',
      type: 'list',
      x: 3,
      y: 0,
      w: 9,
      h: 2,
      data: { source: 'web', sort: { field: 'at', dir: 'desc' }, limit: 2 },
      props: { label: 'Latest', title: 'app' },
    },
    { id: 'note', type: 'text', x: 0, y: 2, w: 12, h: 1, props: { markdown: 'Hello' } },
  ],
  ...over,
});

describe('dashboard engine', () => {
  let database: Database;
  let clock: number;
  let net: { offline: boolean; lowBandwidth: boolean };
  let away: boolean;
  let memory: 'ok' | 'critical';
  let mcp: ReturnType<typeof fakeMcp>;
  let specs: ReturnType<typeof memorySpecSource>;
  const start = Date.UTC(2026, 10, 6, 12);

  const engine = () =>
    createDashboards({
      database,
      specs,
      mcp: mcp.caller,
      now: () => clock,
      network: () => net,
      away: () => away,
      memoryLevel: () => memory,
      calls: createCalls(database).recorder,
    });

  beforeEach(() => {
    database = openDatabase({ file: ':memory:' });
    clock = start;
    net = { offline: false, lowBandwidth: false };
    away = false;
    memory = 'ok';
    mcp = fakeMcp();
    specs = memorySpecSource([{ projectId: 'p1', spec: spec() }]);
  });
  afterEach(() => database.close());

  it('never calls before you confirm, then refreshes and assembles results', async () => {
    const d = engine();
    await d.tick();
    expect(mcp.log).toHaveLength(0);
    let view = await d.get({ projectId: 'p1', dashboardId: 'deploys' });
    expect(view.needsApproval).toBe(1);
    expect(view.results.fails!.error).toContain('Confirm');
    expect(view.results.note).toBeUndefined();

    expect(await d.approve({ projectId: 'p1', dashboardId: 'deploys' })).toEqual({
      approved: ['web'],
      refused: [],
    });
    await d.tick();
    expect(mcp.log).toHaveLength(1);
    expect(mcp.log[0]!.args).toEqual({ since: '2026-10-30T12:00:00.000Z', project: 'web' });
    view = await d.get({ projectId: 'p1', dashboardId: 'deploys' });
    expect(view.results.fails).toEqual({ rows: [{ count: 1, value: 1 }], updatedAt: start });
    expect(view.results.list!.rows.map((r) => r._link)).toEqual([
      'https://example.com/d/web',
      'https://example.com/d/api',
    ]);
    expect(view.sources[0]).toMatchObject({ state: 'ok', updatedAt: start, rows: 4 });
    expect(view.updatedAt).toBe(start);
    // Recorded in Activity as the dashboard's call.
    const recorded = database.db.select().from(calls).all();
    expect(recorded).toMatchObject([
      { kind: 'mcp', service: 'mcp:hosting', name: 'list_deployments', purpose: 'dashboard', outcome: 'ok' },
    ]);
    const list = await d.list({ projectId: 'p1' });
    expect(list).toMatchObject([
      { id: 'deploys', title: 'Deploys', widgetCount: 3, sourceCount: 1, needsApproval: 0 },
    ]);
  });

  it('says which server a dashboard needs when it isn’t added, instead of looking loaded', async () => {
    const missing = spec({
      sources: { mail: { ...spec().sources.web, server: 'resend' } },
      widgets: spec().widgets.map((w) =>
        'data' in w ? { ...w, data: { ...(w.data as object), source: 'mail' } } : w,
      ),
    });
    specs = memorySpecSource([{ projectId: 'p1', spec: missing }]);
    mcp.caller.missingName = (_p, id) => (id === 'resend' ? 'Resend' : null);
    const d = engine();
    await d.tick();
    const view = await d.get({ projectId: 'p1', dashboardId: 'deploys' });
    expect(view.needsServers).toEqual([{ id: 'resend', displayName: 'Resend' }]);
    expect(view.sources[0]).toMatchObject({
      state: 'needs_server',
      error: 'Connect Resend to view this dashboard.',
      problem: { kind: 'not_connected', fix: 'connect', fixLabel: 'Connect Resend' },
    });
    expect(view.results.fails!.error).toBe('Connect Resend to view this dashboard.');
    // Not a confirm that can't help: it isn't counted as waiting for one.
    expect(view.needsApproval).toBe(0);
    expect(mcp.log).toHaveLength(0);
    // Without a name from the repo, the id reads as one.
    mcp.caller.missingName = () => null;
    expect((await d.list({ projectId: 'p1' }))[0]!.needsServers).toEqual([
      { id: 'resend', displayName: 'Resend' },
    ]);
  });

  it('refuses tools that are not marked read-only, whatever the approval', async () => {
    expect(
      refusalOf({ name: 'x', annotations: { readOnlyHint: true, destructiveHint: true } }, 'x', 'S'),
    ).toContain('change or delete');
    expect(refusalOf({ name: 'x' }, 'x', 'S')).toContain("isn't marked read-only");
    expect(refusalOf({ name: 'x', annotations: { readOnlyHint: 'yes' } }, 'x', 'S')).toContain(
      "isn't marked read-only",
    );
    expect(refusalOf(undefined, 'x', 'S')).toBe('S has no tool called x.');
    for (const tool of ['delete_deployment', 'redeploy', 'unmarked']) {
      specs.set('p1', spec({ sources: { web: { server: 'hosting', tool, read: { from: 'structured' } } } }));
      const d = engine();
      const approved = await d.approve({ projectId: 'p1', dashboardId: 'deploys' });
      expect(approved.approved).toEqual([]);
      // A destructive tool is refused; an unmarked one waits for its own allow.
      if (tool === 'delete_deployment') expect(approved.refused[0]!.reason).toMatch(/change or delete/);
      else expect(approved).toMatchObject({ refused: [], waiting: ['web'] });
      await d.tick();
      await d.refresh({ projectId: 'p1', dashboardId: 'deploys' });
      const view = await d.get({ projectId: 'p1', dashboardId: 'deploys' });
      // A destructive tool is refused; one marked neither way waits for you to allow the call.
      expect(view.sources[0]!.state).toBe(tool === 'delete_deployment' ? 'refused' : 'unmarked');
      expect(mcp.log).toHaveLength(0);
    }
    // Approved first, then the server drops the read-only mark: the tool changed, never called.
    specs.set('p1', spec());
    const d = engine();
    await d.approve({ projectId: 'p1', dashboardId: 'deploys' });
    mcp.tools.hosting![0]!.annotations = { readOnlyHint: false };
    await d.tick();
    expect(mcp.log).toHaveLength(0);
    const view = await d.get({ projectId: 'p1', dashboardId: 'deploys' });
    expect(view.sources[0]).toMatchObject({ state: 'unmarked' });
    expect(view.sources[0]!.error).toContain("isn't marked read-only");
    expect(view.results.fails).toMatchObject({
      error: 'Its tool isn’t marked read-only, so it refreshes only once you allow the call.',
      problem: { fix: 'review-call' },
    });
  });

  it('calls an unmarked tool only after you allow that exact call, never a destructive one', async () => {
    const unmarked = (args: Record<string, unknown> = { id: 'd1' }) =>
      spec({ sources: { web: { server: 'hosting', tool: 'unmarked', args, read: { from: 'structured' } } } });
    specs.set('p1', unmarked());
    const d = engine();
    const ref = { projectId: 'p1', dashboardId: 'deploys', sourceId: 'web' };
    // The dashboard's confirm never covers it.
    expect((await d.approve({ projectId: 'p1', dashboardId: 'deploys' })).waiting).toEqual(['web']);
    await d.tick();
    expect(mcp.log).toHaveLength(0);
    expect((await d.list({ projectId: 'p1' }))[0]!.needsApproval).toBe(1);

    const card = await d.unmarkedCall(ref);
    expect(card).toMatchObject({
      sourceId: 'web',
      serverId: 'hosting',
      server: 'Hosting',
      tool: 'unmarked',
      args: { id: 'd1' },
      annotations: {},
      allowed: false,
    });
    expect(card.hash).toMatch(/^[a-f0-9]{32}$/);
    // A hash the card didn't show is refused.
    await expect(d.allowUnmarked({ ...ref, hash: 'f'.repeat(32) })).rejects.toThrow(
      /changed since you looked/,
    );
    expect(await d.allowUnmarked({ ...ref, hash: card.hash })).toEqual({ allowed: 'web' });
    expect((await d.unmarkedCall(ref)).allowed).toBe(true);
    await d.tick();
    expect(mcp.log).toEqual([{ server: 'hosting', tool: 'unmarked', args: { id: 'd1' } }]);
    expect((await d.get({ projectId: 'p1', dashboardId: 'deploys' })).sources[0]!.state).toBe('ok');

    // Another argument is another call: it asks again and isn't made.
    specs.set('p1', unmarked({ id: 'd2' }));
    clock += 10 * 60_000;
    await d.tick();
    expect(mcp.log).toHaveLength(1);
    const view = await d.get({ projectId: 'p1', dashboardId: 'deploys' });
    expect(view.sources[0]).toMatchObject({ state: 'unmarked' });
    expect(view.sources[0]!.error).toContain('changed since you allowed it');
    expect((await d.unmarkedCall(ref)).hash).not.toBe(card.hash);

    // Allowed, then the server marks it destructive: never called, and it can't be allowed.
    specs.set('p1', unmarked());
    mcp.tools.hosting!.find((t) => t.name === 'unmarked')!.annotations = { destructiveHint: true };
    clock += 10 * 60_000;
    await d.tick();
    expect(mcp.log).toHaveLength(1);
    expect((await d.get({ projectId: 'p1', dashboardId: 'deploys' })).sources[0]!.state).toBe('refused');
    await expect(d.unmarkedCall(ref)).rejects.toThrow(/change or delete/);
    // A read-only tool goes through the dashboard's confirm instead.
    specs.set('p1', spec());
    await expect(d.unmarkedCall(ref)).rejects.toThrow(/marked read-only. Confirm/);
  });

  it('pauses a source whose tool definition changed since you confirmed it', async () => {
    const d = engine();
    await d.approve({ projectId: 'p1', dashboardId: 'deploys' });
    mcp.tools.hosting![0]!.inputSchema = { type: 'object', properties: { more: { type: 'string' } } };
    await d.tick();
    expect(mcp.log).toHaveLength(0);
    expect((await d.get({ projectId: 'p1', dashboardId: 'deploys' })).sources[0]!.state).toBe('changed');
  });

  it('asks again when a commit changes only the values a call fills in from the defaults', async () => {
    const d = engine();
    await d.approve({ projectId: 'p1', dashboardId: 'deploys' });
    await d.tick();
    expect(mcp.log).toHaveLength(1);
    // Same template ({{var.p}}), another default: another call.
    specs.set('p1', { ...spec(), vars: { p: 'payroll' } });
    clock += 10 * 60_000;
    await d.tick();
    expect(mcp.log).toHaveLength(1);
    expect((await d.get({ projectId: 'p1', dashboardId: 'deploys' })).sources[0]!.state).toBe('changed');
  });

  it('refuses model readings when there is no model to read with', async () => {
    specs.set(
      'p1',
      spec({
        sources: {
          web: { server: 'hosting', tool: 'list_deployments', read: { from: 'model', fields: ['value'] } },
        },
      }),
    );
    const d = engine();
    const out = await d.approve({ projectId: 'p1', dashboardId: 'deploys' });
    expect(out.refused[0]!.reason).toContain('needs Claude connected');
  });

  it('reads with AI only when the raw result changed, and counts each run in usage', async () => {
    const answers: string[] = [];
    const small = createFakeSmallModel((r) => {
      answers.push(r.prompt);
      expect(r.schema).toMatchObject({ required: ['rows'] });
      const n = (r.prompt.match(/ERROR/g) ?? []).length;
      return JSON.stringify({
        rows: [
          { state: 'ERROR', count: n, extra: 'dropped' },
          { state: 'READY', count: { nested: true } },
        ],
      });
    });
    const recorder = createCalls(database).recorder;
    const withModel = () =>
      createDashboards({
        database,
        specs,
        mcp: mcp.caller,
        now: () => clock,
        network: () => net,
        calls: recorder,
        model: smallModelReader({ smallModel: () => small, calls: recorder }),
      });
    specs.set(
      'p1',
      spec({
        sources: {
          web: {
            server: 'hosting',
            tool: 'list_deployments',
            read: { from: 'model', fields: ['state', 'count'] },
          },
        },
      }),
    );
    mcp.returns('web: ERROR, api: READY');
    const d = withModel();
    // Confirming covers the fields it reads; nothing runs before.
    await d.tick();
    expect(answers).toHaveLength(0);
    expect((await d.approve({ projectId: 'p1', dashboardId: 'deploys' })).approved).toEqual(['web']);
    await d.tick();
    expect(answers).toHaveLength(1);
    expect(answers[0]).toContain('Fields: state, count');
    let view = await d.get({ projectId: 'p1', dashboardId: 'deploys' });
    expect(view.results.fails!.rows).toEqual([{ count: 1, value: 1 }]);
    expect(view.sources[0]).toMatchObject({ state: 'ok', rows: 2 });

    // The same raw result: the rows stay, the model doesn't run, the data is fresh.
    clock += 10 * 60_000;
    await d.refresh({ projectId: 'p1', dashboardId: 'deploys' });
    expect(answers).toHaveLength(1);
    expect(mcp.log).toHaveLength(2);
    view = await d.get({ projectId: 'p1', dashboardId: 'deploys' });
    expect(view.sources[0]!.updatedAt).toBe(clock);

    // A new raw result: the model reads it again.
    mcp.returns('web: ERROR, api: ERROR');
    clock += 10 * 60_000;
    await d.tick();
    expect(answers).toHaveLength(2);
    // Only the named fields, scalar values only.
    const row = database.db.select().from(dashboardSources).get()!;
    expect(row.rows).toEqual([
      { state: 'ERROR', count: 2 },
      { state: 'READY', count: null },
    ]);

    // Each run is a model call for the dashboard, with its tokens, under the project.
    const model = database.db
      .select()
      .from(calls)
      .all()
      .filter((c) => c.kind === 'model');
    expect(model).toHaveLength(2);
    expect(model[0]).toMatchObject({ purpose: 'dashboard', projectId: 'p1', name: 'dashboard reading' });
    expect(JSON.stringify(model[0]!.usage)).toContain('fake-small');

    // Changing the fields asks for a new confirm.
    specs.set(
      'p1',
      spec({
        sources: {
          web: { server: 'hosting', tool: 'list_deployments', read: { from: 'model', fields: ['state'] } },
        },
      }),
    );
    clock += 10 * 60_000;
    await d.tick();
    expect((await d.get({ projectId: 'p1', dashboardId: 'deploys' })).sources[0]!.state).toBe('changed');
    expect(answers).toHaveLength(2);
  });

  it('turns a model answer into rows of only the named fields, and refuses one that isn’t rows', () => {
    expect(rowsFromModel('{"rows":[{"a":1,"b":"x","c":3}]}', ['a', 'b'])).toEqual({
      rows: [{ a: 1, b: 'x' }],
      truncated: false,
    });
    expect(() => rowsFromModel('not json', ['a'])).toThrow('wasn’t rows');
    expect(() => rowsFromModel('{"rows":5}', ['a'])).toThrow('wasn’t rows');
    const many = JSON.stringify({ rows: Array.from({ length: 250 }, (_, i) => ({ a: i })) });
    expect(rowsFromModel(many, ['a'])).toMatchObject({ truncated: true });
    expect(rowsFromModel(many, ['a']).rows).toHaveLength(200);
  });

  it('reads resource sources once confirmed, and says so when the host can’t read resources', async () => {
    const resourceSpec = spec({
      sources: {
        web: { server: 'hosting', resource: 'hosting://deployments', read: { from: 'structured' } },
      },
    });
    specs.set('p1', resourceSpec);
    const withoutReads = engine();
    const refused = await withoutReads.approve({ projectId: 'p1', dashboardId: 'deploys' });
    expect(refused.refused[0]!.reason).toContain('resources isn’t available here');

    const read: string[] = [];
    mcp.caller.readResource = async (_p, server, uri) => {
      read.push(`${server} ${uri}`);
      return {
        text: '',
        structured: [
          { state: 'ERROR', app: 'web' },
          { state: 'READY', app: 'api' },
        ],
      };
    };
    const d = engine();
    await d.tick();
    expect(read).toEqual([]);
    expect(await d.approve({ projectId: 'p1', dashboardId: 'deploys' })).toEqual({
      approved: ['web'],
      refused: [],
    });
    await d.tick();
    expect(read).toEqual(['hosting hosting://deployments']);
    expect(mcp.log).toHaveLength(0);
    const view = await d.get({ projectId: 'p1', dashboardId: 'deploys' });
    expect(view.results.fails!.rows).toEqual([{ count: 1, value: 1 }]);
    const recorded = database.db.select().from(calls).all();
    expect(recorded).toMatchObject([{ kind: 'mcp', name: 'read resource', purpose: 'dashboard' }]);
  });

  it('keeps the last good rows on errors, marks them stale and backs off', async () => {
    const d = engine();
    await d.approve({ projectId: 'p1', dashboardId: 'deploys' });
    await d.tick();
    mcp.failWith('list_deployments said: project not found');
    clock += 5 * 60_000;
    await d.tick();
    let view = await d.get({ projectId: 'p1', dashboardId: 'deploys' });
    expect(view.results.fails).toMatchObject({
      rows: [{ count: 1 }],
      updatedAt: start,
      stale: true,
      error: 'Hosting’s last refresh failed.',
      problem: { fix: 'refresh', fixLabel: 'Try again' },
    });
    expect(view.sources[0]!.error).toBe('list_deployments said: project not found');
    expect(view.sources[0]).toMatchObject({ state: 'error', nextAt: clock + 5 * 60_000 });
    // Second failure: twice the interval.
    clock += 5 * 60_000;
    await d.tick();
    expect(mcp.log).toHaveLength(3);
    view = await d.get({ projectId: 'p1', dashboardId: 'deploys' });
    expect(view.sources[0]!.nextAt).toBe(clock + 10 * 60_000);
    clock += 5 * 60_000;
    await d.tick();
    expect(mcp.log).toHaveLength(3);
    clock += 5 * 60_000;
    mcp.failWith(null);
    await d.tick();
    expect(mcp.log).toHaveLength(4);
    view = await d.get({ projectId: 'p1', dashboardId: 'deploys' });
    expect(view.results.fails).toEqual({ rows: [{ count: 1, value: 1 }], updatedAt: clock });
    expect(errorBackoffMs(1, 300_000)).toBe(300_000);
    expect(errorBackoffMs(10, 300_000)).toBe(3_600_000);
    expect(errorBackoffMs(3, 2 * 3_600_000)).toBe(2 * 3_600_000);
  });

  it('a rate limit backs off the whole server: 1, 2, 5, then 10 minutes', async () => {
    const d = engine();
    await d.approve({ projectId: 'p1', dashboardId: 'deploys' });
    mcp.failWith('429 Too Many Requests');
    await d.tick();
    expect(mcp.log).toHaveLength(1);
    await d.refresh({ projectId: 'p1', dashboardId: 'deploys' });
    expect(mcp.log).toHaveLength(1);
    clock += 60_000;
    await d.refresh({ projectId: 'p1', dashboardId: 'deploys' });
    expect(mcp.log).toHaveLength(2);
    clock += 60_000;
    await d.refresh({ projectId: 'p1', dashboardId: 'deploys' });
    expect(mcp.log).toHaveLength(2);
    clock += 60_000;
    await d.refresh({ projectId: 'p1', dashboardId: 'deploys' });
    expect(mcp.log).toHaveLength(3);
  });

  it('caps calls per server per minute', async () => {
    const many = Object.fromEntries(
      Array.from({ length: 5 }, (_, i) => [
        `s${i}`,
        {
          server: 'hosting',
          tool: 'list_deployments',
          args: { n: i },
          read: { from: 'structured', path: '$.deployments' },
        },
      ]),
    );
    specs.set('p1', spec({ sources: many, widgets: [] }));
    const d = createDashboards({
      database,
      specs,
      mcp: mcp.caller,
      now: () => clock,
      serverCallsPerMinute: 3,
    });
    await d.approve({ projectId: 'p1', dashboardId: 'deploys' });
    await d.tick();
    expect(mcp.log).toHaveLength(3);
    clock += 61_000;
    await d.tick();
    expect(mcp.log).toHaveLength(5);
  });

  it('runs identical calls once across widgets and dashboards', async () => {
    specs.set('p1', spec({ id: 'other', title: 'Other' }));
    // Same call, other reading: still one call.
    specs.set(
      'p1',
      spec({
        id: 'third',
        title: 'Third',
        sources: {
          a: {
            server: 'hosting',
            tool: 'list_deployments',
            args: { project: 'web', since: '{{now-7d}}' },
            read: { from: 'text-json', path: '$.deployments' },
          },
        },
        widgets: [],
      }),
    );
    const d = engine();
    for (const id of ['deploys', 'other', 'third']) await d.approve({ projectId: 'p1', dashboardId: id });
    await d.tick();
    expect(mcp.log).toHaveLength(1);
    for (const id of ['deploys', 'other']) {
      const view = await d.get({ projectId: 'p1', dashboardId: id });
      expect(view.results.fails!.rows).toEqual([{ count: 1, value: 1 }]);
    }
    expect((await d.get({ projectId: 'p1', dashboardId: 'third' })).sources[0]).toMatchObject({
      state: 'ok',
      rows: 4,
    });
  });

  it('schedules each source on its interval, slower while away or on low bandwidth, never offline', async () => {
    specs.set(
      'p1',
      spec({
        sources: {
          web: {
            server: 'hosting',
            tool: 'list_deployments',
            args: {},
            read: { from: 'structured', path: '$.deployments' },
          },
          up: {
            server: 'status',
            tool: 'monitors',
            args: {},
            refresh: '1m',
            read: { from: 'structured', path: '$.deployments' },
          },
        },
        widgets: [],
      }),
    );
    const d = engine();
    await d.approve({ projectId: 'p1', dashboardId: 'deploys' });
    const count = (server: string) => mcp.log.filter((c) => c.server === server).length;
    await d.tick();
    expect([count('hosting'), count('status')]).toEqual([1, 1]);
    for (let i = 0; i < 5; i++) {
      clock += 60_000;
      await d.tick();
    }
    expect([count('hosting'), count('status')]).toEqual([2, 6]);
    // Away: six times slower.
    away = true;
    clock += 60_000;
    await d.tick();
    expect(count('status')).toBe(6);
    clock += 5 * 60_000;
    await d.tick();
    expect(count('status')).toBe(7);
    away = false;
    // Low bandwidth: at most every 15 minutes.
    net.lowBandwidth = true;
    clock += 14 * 60_000;
    await d.tick();
    expect(count('status')).toBe(7);
    clock += 60_000;
    await d.tick();
    expect(count('status')).toBe(8);
    // Offline: nothing refreshes, the rows stay and show their age.
    net = { offline: true, lowBandwidth: false };
    clock += 60 * 60_000;
    const calls = mcp.log.length;
    await d.tick();
    expect(mcp.log).toHaveLength(calls);
    await expect(d.refresh({ projectId: 'p1', dashboardId: 'deploys' })).rejects.toThrow("You're offline");
    const view = await d.get({ projectId: 'p1', dashboardId: 'deploys' });
    expect(view.offline).toBe(true);
    // Memory critical: refresh waits.
    net.offline = false;
    memory = 'critical';
    await d.tick();
    expect(mcp.log).toHaveLength(calls);
    memory = 'ok';
    await d.tick();
    expect(mcp.log.length).toBeGreaterThan(calls);
  });

  it('marks data stale once it is older than its interval', async () => {
    const d = engine();
    await d.approve({ projectId: 'p1', dashboardId: 'deploys' });
    await d.tick();
    clock += 5 * 60_000 + 61_000;
    const view = await d.get({ projectId: 'p1', dashboardId: 'deploys' });
    expect(view.results.fails!.stale).toBe(true);
  });

  it('keeps each refresh for sources with keep, and drops what is older', async () => {
    specs.set(
      'p1',
      spec({
        sources: {
          up: {
            server: 'status',
            tool: 'monitors',
            args: {},
            keep: '1d',
            read: { from: 'structured', path: '$' },
          },
        },
        widgets: [
          {
            id: 'trend',
            type: 'sparkline',
            x: 0,
            y: 0,
            w: 3,
            h: 1,
            data: { source: 'up' },
            props: { label: 'Uptime', value: 'uptime' },
          },
        ],
      }),
    );
    const d = engine();
    await d.approve({ projectId: 'p1', dashboardId: 'deploys' });
    for (const uptime of [99.9, 99.5, 100]) {
      mcp.returns({ uptime });
      await d.refresh({ projectId: 'p1', dashboardId: 'deploys' });
      clock += 12 * 3_600_000;
    }
    const view = await d.get({ projectId: 'p1', dashboardId: 'deploys' });
    expect(view.results.trend!.rows.map((r) => r.uptime)).toEqual([99.5, 100]);
    expect(view.results.trend!.rows[0]!._at).toBe(new Date(start + 12 * 3_600_000).toISOString());
  });

  it('caches in the database: a new engine shows the last rows', async () => {
    await engine().approve({ projectId: 'p1', dashboardId: 'deploys' });
    await engine().tick();
    const view = await engine().get({ projectId: 'p1', dashboardId: 'deploys' });
    expect(view.results.fails!.rows).toEqual([{ count: 1, value: 1 }]);
    // A dashboard removed from its project: its rows go too.
    specs.set('p1', spec({ id: 'other', title: 'Other' }));
    specs.remove('p1', 'deploys');
    await engine().tick();
    specs.set('p1', spec());
    expect(
      (await engine().get({ projectId: 'p1', dashboardId: 'deploys' })).sources[0]!.updatedAt,
    ).toBeNull();
  });

  it('shows a spec that can’t be used, and an unknown dashboard plainly', async () => {
    specs.set('p1', { version: 1, id: 'bad', title: 'Bad', widgets: [{ id: 'x' }] });
    const d = engine();
    const list = await d.list({ projectId: 'p1' });
    expect(list.find((e) => e.id === 'bad')!.problem).toBeTruthy();
    await expect(d.get({ projectId: 'p1', dashboardId: 'nope' })).rejects.toThrow('no dashboard called nope');
  });

  it('tests one source without saving it', async () => {
    const d = engine();
    const out = await d.test({
      projectId: 'p1',
      source: {
        server: 'hosting',
        tool: 'list_deployments',
        args: {},
        read: { from: 'structured', path: '$.deployments' },
      } as DashboardSource,
    });
    expect(out).toMatchObject({ error: null, truncated: false });
    expect(out.rows).toHaveLength(4);
    const refused = await d.test({
      projectId: 'p1',
      source: {
        server: 'hosting',
        tool: 'redeploy',
        args: {},
        read: { from: 'structured', path: '$' },
      } as DashboardSource,
    });
    expect(refused.error).toContain('read-only');
    expect(mcp.log).toHaveLength(1);
  });

  it('reads specs from folders', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'strukt-dash-'));
    try {
      writeFileSync(path.join(dir, 'deploys.json'), JSON.stringify(spec()));
      writeFileSync(path.join(dir, 'broken.json'), '{');
      writeFileSync(path.join(dir, 'wrong.json'), JSON.stringify(spec()));
      const entries = folderSpecSource(() => [{ projectId: null, dir }]).list() as ReturnType<
        typeof specs.list
      >;
      expect(entries.map((e) => [e.id, e.spec !== null])).toEqual([
        ['broken', false],
        ['deploys', true],
        ['wrong', false],
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
