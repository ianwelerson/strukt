/**
 * Refresh and execution and global and project dashboards, with fakes: no
 * model call on refresh, a fake clock, shared calls, a slow source while others draw, a rate
 * limit, a very large result, one failing source of three, stale data, a changed source, and
 * the same server in two projects as two sources.
 */
import { openDatabase, type Database } from '@strukt/db';
import { createInterrupts } from '@strukt/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createCalls,
  createDashboards,
  memorySpecSource,
  MAX_SOURCE_ROWS,
  type DashboardModelReader,
  type McpCaller,
  type McpToolInfo,
} from '../src';

const READ: McpToolInfo['annotations'] = { readOnlyHint: true };
const start = Date.UTC(2026, 10, 8, 12);

type Behavior = (args: Record<string, unknown>, project: string | null) => unknown;

/** Servers by id, each with one read-only tool `list` whose answer the test sets. */
function servers(initial: Record<string, Behavior>) {
  const behave = { ...initial };
  const log: { server: string; project: string | null; args: Record<string, unknown> }[] = [];
  const caller: McpCaller = {
    // A project's server is its own connection, with its own sign-in: its own key.
    server: (p, id) =>
      behave[id]
        ? { key: `${p ?? ''}/${id}`, displayName: id[0]!.toUpperCase() + id.slice(1), enabled: true }
        : null,
    listTools: async () => [{ name: 'list', annotations: READ, inputSchema: { type: 'object' } }],
    callTool: async (project, server, _tool, args) => {
      log.push({ server, project, args });
      const out = await behave[server]!(args, project);
      return { text: JSON.stringify(out), structured: out };
    },
  };
  return { caller, log, behave };
}

const src = (server: string, over: Record<string, unknown> = {}) => ({
  server,
  tool: 'list',
  args: {},
  read: { from: 'structured', path: '$.items' },
  ...over,
});
const count = (id: string, source: string, x: number) => ({
  id,
  type: 'stat',
  x,
  y: 0,
  w: 3,
  h: 1,
  data: { source, reduce: 'count' },
  props: { label: id },
});
const items = (n: number) => ({ items: Array.from({ length: n }, (_, i) => ({ id: i })) });

let database: Database;
let clock: number;
beforeEach(() => {
  database = openDatabase({ file: ':memory:' });
  clock = start;
});
afterEach(() => {
  database.close();
  vi.useRealTimers();
});

function engine(
  specs: ReturnType<typeof memorySpecSource>,
  mcp: McpCaller,
  more: Partial<Parameters<typeof createDashboards>[0]> = {},
) {
  return createDashboards({ database, specs, mcp, now: () => clock, ...more });
}

describe('refresh spends no AI', () => {
  it('a refresh run makes no model call; a model reading runs only on a changed result', async () => {
    const reader: DashboardModelReader = {
      read: vi.fn(async () => ({ rows: [{ state: 'up' }], truncated: false })),
    };
    const s = servers({
      a: () => items(3),
      b: () => items(2),
      prose: () => ({ items: [], note: 'All good' }),
    });
    const specs = memorySpecSource([
      {
        projectId: 'p1',
        spec: {
          version: 1,
          id: 'd',
          title: 'D',
          sources: { a: src('a'), b: src('b') },
          widgets: [count('a', 'a', 0), count('b', 'b', 3)],
        },
      },
    ]);
    const d = engine(specs, s.caller, { model: reader });
    await d.approve({ projectId: 'p1', dashboardId: 'd' });
    for (let i = 0; i < 10; i++) {
      await d.tick();
      await d.refresh({ projectId: 'p1', dashboardId: 'd' });
      clock += 5 * 60_000;
    }
    expect(s.log.length).toBeGreaterThan(10);
    expect(reader.read).not.toHaveBeenCalled();

    // A source read with AI: once for a result, never again for the same one.
    specs.set('p1', {
      version: 1,
      id: 'm',
      title: 'M',
      sources: { p: src('prose', { read: { from: 'model', fields: ['state'] } }) },
      widgets: [count('p', 'p', 0)],
    });
    await d.approve({ projectId: 'p1', dashboardId: 'm' });
    await d.refresh({ projectId: 'p1', dashboardId: 'm' });
    await d.refresh({ projectId: 'p1', dashboardId: 'm' });
    expect(reader.read).toHaveBeenCalledTimes(1);
    s.behave.prose = () => ({ items: [], note: 'One down' });
    await d.refresh({ projectId: 'p1', dashboardId: 'm' });
    expect(reader.read).toHaveBeenCalledTimes(2);
  });
});

describe('scheduling and caching', () => {
  it('refreshes each source on its interval on a fake clock, from 1m to 24h, and Refresh runs now', async () => {
    const s = servers({ fast: () => items(1), daily: () => items(1) });
    const specs = memorySpecSource([
      {
        projectId: 'p1',
        spec: {
          version: 1,
          id: 'd',
          title: 'D',
          sources: { f: src('fast', { refresh: '1m' }), d: src('daily', { refresh: '24h' }) },
          widgets: [count('f', 'f', 0), count('d', 'd', 3)],
        },
      },
    ]);
    const d = engine(specs, s.caller);
    await d.approve({ projectId: 'p1', dashboardId: 'd' });
    const calls = (server: string) => s.log.filter((c) => c.server === server).length;
    for (let m = 0; m <= 24 * 60; m += 60) {
      await d.tick();
      clock += 60 * 60_000;
    }
    expect(calls('daily')).toBe(2);
    expect(calls('fast')).toBe(25);
    await d.refresh({ projectId: 'p1', dashboardId: 'd' });
    expect([calls('fast'), calls('daily')]).toEqual([26, 3]);
  });

  it('two widgets on one call make one call', async () => {
    const s = servers({ a: () => items(4) });
    const specs = memorySpecSource([
      {
        projectId: 'p1',
        spec: {
          version: 1,
          id: 'd',
          title: 'D',
          sources: { a: src('a'), again: src('a') },
          widgets: [count('one', 'a', 0), count('two', 'a', 3), count('three', 'again', 6)],
        },
      },
    ]);
    const d = engine(specs, s.caller);
    await d.approve({ projectId: 'p1', dashboardId: 'd' });
    await d.tick();
    expect(s.log).toHaveLength(1);
    const view = await d.get({ projectId: 'p1', dashboardId: 'd' });
    expect([view.results.one!.rows[0], view.results.three!.rows[0]]).toEqual([
      { count: 4, value: 4 },
      { count: 4, value: 4 },
    ]);
  });
});

describe('slow, rate-limited, large, failing and stale sources', () => {
  const three = () =>
    memorySpecSource([
      {
        projectId: 'p1',
        spec: {
          version: 1,
          id: 'd',
          title: 'D',
          sources: { a: src('alpha'), b: src('beta'), c: src('gamma') },
          widgets: [count('a', 'a', 0), count('b', 'b', 3), count('c', 'c', 6)],
        },
      },
    ]);

  it('a 20 s source doesn’t hold the others back; one past 30 s fails with its own words', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let wait = 20_000;
    const s = servers({
      alpha: () => new Promise((r) => setTimeout(() => r(items(1)), wait)),
      beta: () => items(2),
      gamma: () => items(3),
    });
    const d = engine(three(), s.caller);
    await d.approve({ projectId: 'p1', dashboardId: 'd' });
    const run = d.tick();
    await vi.advanceTimersByTimeAsync(10);
    let view = await d.get({ projectId: 'p1', dashboardId: 'd' });
    expect(view.results.b!.rows[0]).toMatchObject({ value: 2 });
    expect(view.results.c!.rows[0]).toMatchObject({ value: 3 });
    expect(view.sources.find((x) => x.id === 'a')!.state).toBe('pending');
    await vi.advanceTimersByTimeAsync(20_000);
    await run;
    view = await d.get({ projectId: 'p1', dashboardId: 'd' });
    expect(view.results.a!.rows[0]).toMatchObject({ value: 1 });

    wait = 45_000;
    clock += 5 * 60_000;
    const again = d.tick();
    await vi.advanceTimersByTimeAsync(31_000);
    await again;
    view = await d.get({ projectId: 'p1', dashboardId: 'd' });
    expect(view.results.a).toMatchObject({
      error: 'Alpha took too long to answer.',
      problem: { kind: 'timeout', fixLabel: 'Try again' },
      rows: [{ value: 1 }],
      stale: true,
    });
    expect(view.results.b!.error).toBeUndefined();
  });

  it('a 429 backs that server off, honours Retry-After, and the other servers keep refreshing', async () => {
    let limited = true;
    const s = servers({
      alpha: () => {
        if (limited) throw new Error('429 Too Many Requests. Retry-After: 180');
        return items(1);
      },
      beta: () => items(2),
      gamma: () => items(3),
    });
    const d = engine(three(), s.caller);
    await d.approve({ projectId: 'p1', dashboardId: 'd' });
    await d.tick();
    const calls = (server: string) => s.log.filter((c) => c.server === server).length;
    expect([calls('alpha'), calls('beta')]).toEqual([1, 1]);
    // Within the 3 minutes it asked for, refresh doesn't call it again; the others do.
    for (const step of [60_000, 60_000]) {
      clock += step;
      await d.refresh({ projectId: 'p1', dashboardId: 'd' });
    }
    expect([calls('alpha'), calls('beta')]).toEqual([1, 3]);
    limited = false;
    clock += 61_000;
    await d.refresh({ projectId: 'p1', dashboardId: 'd' });
    expect(calls('alpha')).toBe(2);
    const view = await d.get({ projectId: 'p1', dashboardId: 'd' });
    expect(view.results.a!.rows[0]).toMatchObject({ value: 1 });
  });

  it('50,000 rows: keeps the latest 1,000 and the widget says it shows the latest', async () => {
    const base = Date.UTC(2026, 0, 1);
    const s = servers({
      alpha: () => ({
        items: Array.from({ length: 50_000 }, (_, i) => ({
          id: i,
          at: new Date(base + i * 60_000).toISOString(),
        })),
      }),
    });
    const specs = memorySpecSource([
      {
        projectId: 'p1',
        spec: {
          version: 1,
          id: 'd',
          title: 'D',
          sources: { a: src('alpha') },
          widgets: [
            count('n', 'a', 0),
            {
              id: 'list',
              type: 'list',
              x: 3,
              y: 0,
              w: 9,
              h: 2,
              data: { source: 'a', sort: { field: 'at', dir: 'desc' }, limit: 3 },
              props: { label: 'Latest', title: 'id', time: 'at' },
            },
          ],
        },
      },
    ]);
    const d = engine(specs, s.caller);
    await d.approve({ projectId: 'p1', dashboardId: 'd' });
    await d.tick();
    const view = await d.get({ projectId: 'p1', dashboardId: 'd' });
    expect(view.sources[0]).toMatchObject({ state: 'ok', rows: MAX_SOURCE_ROWS, truncated: true });
    expect(view.results.n).toMatchObject({ rows: [{ value: 1000 }], truncated: true });
    expect(view.results.list!.rows.map((r) => r.id)).toEqual([49_999, 49_998, 49_997]);
  });

  it('one failing source of three: the other two draw, and only its widgets say why', async () => {
    const s = servers({
      alpha: () => items(1),
      beta: () => {
        throw new Error('503 Service Unavailable');
      },
      gamma: () => items(3),
    });
    const d = engine(three(), s.caller);
    await d.approve({ projectId: 'p1', dashboardId: 'd' });
    await d.tick();
    const view = await d.get({ projectId: 'p1', dashboardId: 'd' });
    expect(view.results.a).toEqual({ rows: [{ count: 1, value: 1 }], updatedAt: start });
    expect(view.results.c).toEqual({ rows: [{ count: 3, value: 3 }], updatedAt: start });
    expect(view.results.b).toMatchObject({
      error: 'Beta isn’t answering.',
      problem: { kind: 'unavailable' },
    });
    expect(view.sources[1]!.error).toMatch(/503/);
    expect(view.problems).toBe(1);
    expect(view.sources.map((x) => x.state)).toEqual(['ok', 'error', 'ok']);
  });

  it('a failing server reaches the warning log once a minute, by name, with the secret redacted', async () => {
    const warns: { fields: Record<string, unknown>; msg: string }[] = [];
    const log = { warn: (fields: Record<string, unknown>, msg: string) => void warns.push({ fields, msg }) };
    const calls = createCalls(database, { now: () => clock, log: log as never });
    const secret = 'sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789';
    const s = servers({
      alpha: () => items(1),
      beta: () => {
        throw new Error(`503 Service Unavailable (key ${secret})`);
      },
      gamma: () => items(3),
    });
    const d = engine(three(), s.caller, { calls: calls.recorder });
    await d.approve({ projectId: 'p1', dashboardId: 'd' });
    await d.tick();
    expect(warns).toHaveLength(1);
    expect(warns[0]!.msg).toBe('MCP call failed');
    expect(warns[0]!.fields).toMatchObject({ server: 'beta', tool: 'list' });
    expect(String(warns[0]!.fields.reason)).toMatch(/503 Service Unavailable/);
    expect(JSON.stringify(warns)).not.toContain(secret);
    // The same failure again within a minute isn't logged again; after it, with the count.
    await d.refresh({ projectId: 'p1', dashboardId: 'd' });
    expect(warns).toHaveLength(1);
    clock += 61_000;
    await d.refresh({ projectId: 'p1', dashboardId: 'd' });
    expect(warns).toHaveLength(2);
    expect(warns[1]!.fields).toMatchObject({ server: 'beta', repeated: 1 });
  });

  it('a sleep or a dropped connection mid-call is no failure: no error, no warning, due again', async () => {
    const warns: unknown[] = [];
    const calls = createCalls(database, {
      now: () => clock,
      log: { warn: (f: unknown) => warns.push(f) } as never,
    });
    const hub = createInterrupts();
    let hang = true;
    const s = servers({
      alpha: () => (hang ? new Promise(() => {}) : items(1)),
      beta: () => items(2),
      gamma: () => items(3),
    });
    const d = engine(three(), s.caller, { calls: calls.recorder, interrupted: () => hub.signal() });
    await d.approve({ projectId: 'p1', dashboardId: 'd' });
    const run = d.tick();
    await new Promise((r) => setTimeout(r, 5));
    hub.interrupt('sleep');
    await run;
    let view = await d.get({ projectId: 'p1', dashboardId: 'd' });
    const alpha = view.sources.find((x) => x.id === 'a')!;
    expect(alpha.state).toBe('pending');
    expect(alpha.error).toBeNull();
    expect(view.results.b!.rows[0]).toMatchObject({ value: 2 });
    expect(warns).toEqual([]);
    expect(calls.list({ kinds: ['mcp'] }).find((c) => c.service === 'mcp:alpha')?.outcome).toBe(
      'interrupted',
    );
    // Back: the next tick runs it, with no backoff.
    hang = false;
    hub.back();
    clock += 60_000;
    await d.tick();
    view = await d.get({ projectId: 'p1', dashboardId: 'd' });
    expect(view.results.a!.rows[0]).toMatchObject({ value: 1 });
  });

  it('marks data stale a minute after its interval, and after a failure keeps the last good rows', async () => {
    let fail = false;
    const s = servers({
      alpha: () => {
        if (fail) throw new Error('down');
        return items(2);
      },
    });
    const specs = memorySpecSource([
      {
        projectId: 'p1',
        spec: {
          version: 1,
          id: 'd',
          title: 'D',
          sources: { a: src('alpha') },
          widgets: [count('a', 'a', 0)],
        },
      },
    ]);
    const d = engine(specs, s.caller);
    await d.approve({ projectId: 'p1', dashboardId: 'd' });
    await d.tick();
    clock += 5 * 60_000 + 59_000;
    expect((await d.get({ projectId: 'p1', dashboardId: 'd' })).results.a!.stale).toBeUndefined();
    clock += 2_000;
    expect((await d.get({ projectId: 'p1', dashboardId: 'd' })).results.a).toMatchObject({
      stale: true,
      updatedAt: start,
    });
    fail = true;
    await d.tick();
    expect((await d.get({ projectId: 'p1', dashboardId: 'd' })).results.a).toMatchObject({
      rows: [{ value: 2 }],
      stale: true,
      error: 'Alpha’s last refresh failed.',
    });
  });

  it('a source changed after you confirmed it stops until you confirm it again', async () => {
    const s = servers({ alpha: () => items(1) });
    const spec = (limit: number) => ({
      version: 1,
      id: 'd',
      title: 'D',
      sources: { a: src('alpha', { args: { limit } }) },
      widgets: [count('a', 'a', 0)],
    });
    const specs = memorySpecSource([{ projectId: 'p1', spec: spec(10) }]);
    const d = engine(specs, s.caller);
    await d.approve({ projectId: 'p1', dashboardId: 'd' });
    await d.tick();
    expect(s.log).toHaveLength(1);
    specs.set('p1', spec(500));
    clock += 10 * 60_000;
    await d.tick();
    await d.refresh({ projectId: 'p1', dashboardId: 'd' });
    expect(s.log).toHaveLength(1);
    expect((await d.get({ projectId: 'p1', dashboardId: 'd' })).sources[0]).toMatchObject({
      state: 'changed',
    });
    await d.approve({ projectId: 'p1', dashboardId: 'd' });
    await d.tick();
    expect(s.log.map((c) => c.args)).toEqual([{ limit: 10 }, { limit: 500 }]);
  });
});

describe('global and project dashboards', () => {
  it('one app dashboard reads two projects; the same server in each is two sources with their own errors', async () => {
    const s = servers({
      hosting: (_args, project) => {
        if (project === 'p2') throw new Error('401 Unauthorized');
        return items(project === 'p1' ? 4 : 0);
      },
    });
    const specs = memorySpecSource([
      {
        projectId: null,
        spec: {
          version: 1,
          id: 'prod',
          title: 'Production',
          sources: { web: src('hosting', { project: 'p1' }), api: src('hosting', { project: 'p2' }) },
          widgets: [count('web', 'web', 0), count('api', 'api', 3)],
        },
      },
    ]);
    const d = engine(specs, s.caller);
    await d.approve({ projectId: null, dashboardId: 'prod' });
    await d.tick();
    expect(s.log.map((c) => c.project).sort()).toEqual(['p1', 'p2']);
    const view = await d.get({ projectId: null, dashboardId: 'prod' });
    expect(view.results.web).toEqual({ rows: [{ count: 4, value: 4 }], updatedAt: start });
    expect(view.results.api).toMatchObject({
      error: 'Hosting turned down its key or token.',
      problem: { kind: 'invalid_credentials', fix: 'connections' },
    });
    expect(view.sources[1]!.error).toMatch(/401/);
    expect(view.sources.map((x) => [x.id, x.state])).toEqual([
      ['web', 'ok'],
      ['api', 'error'],
    ]);
    // A project's dashboards don't list the app's, and the app's don't list a project's.
    expect(await d.list({ projectId: 'p1' })).toEqual([]);
    expect((await d.list({ projectId: null })).map((x) => x.id)).toEqual(['prod']);
  });
});
