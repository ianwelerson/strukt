/**
 * The range and filter bar (decision 13, provisional option A): controls in the dashboard's
 * header bound to declared vars. The default lives in the spec and round-trips through
 * `.strukt/dashboards/`; a viewer's choice stays on their Mac, changes the calls without asking
 * for a new confirm, and filters the rows.
 */
import { openDatabase, type Database } from '@strukt/db';
import {
  applyDashboardChange,
  bindDataVars,
  diffDashboards,
  effectiveVars,
  parseDashboardSpec,
  safeParseDashboardSpec,
} from '@strukt/shared';
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createCore, createDashboards, expandArgs, memorySpecSource, type McpCaller } from '../src';

const SPEC = {
  version: 1,
  id: 'email',
  title: 'Email',
  vars: { range: '7d', event: '' },
  controls: [
    { kind: 'range', var: 'range', options: ['24h', '7d', '30d'] },
    {
      kind: 'filter',
      var: 'event',
      label: 'Event',
      options: [
        { value: 'delivered', label: 'Delivered' },
        { value: 'bounced', label: 'Bounced' },
      ],
    },
  ],
  sources: {
    mail: {
      server: 'resend',
      tool: 'list-emails',
      args: { since: '{{now-var.range}}' },
      read: { from: 'structured', path: '$.data' },
    },
  },
  widgets: [
    {
      id: 'n',
      type: 'stat',
      x: 0,
      y: 0,
      w: 3,
      h: 1,
      data: { source: 'mail', filter: { last_event: '{{var.event}}' }, reduce: 'count' },
      props: { label: 'Emails' },
    },
  ],
};
const ROWS = [
  { id: 'a', last_event: 'delivered' },
  { id: 'b', last_event: 'bounced' },
  { id: 'c', last_event: 'delivered' },
];

describe('the spec’s controls', () => {
  it('parses a range and a filter bound to declared vars', () => {
    const spec = parseDashboardSpec(SPEC);
    expect(spec.controls).toEqual([
      { kind: 'range', var: 'range', label: 'Range', options: ['24h', '7d', '30d'] },
      SPEC.controls[1],
    ]);
  });

  it('refuses controls on undeclared vars, defaults they don’t offer and unbound ranges', () => {
    const problems = (over: Record<string, unknown>) => {
      const out = safeParseDashboardSpec({ ...SPEC, ...over });
      return out.success ? [] : out.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`);
    };
    expect(problems({ vars: { event: '' } })).toContain(
      'controls.0.var: Declare range in vars with its default',
    );
    expect(problems({ vars: { range: '90d', event: '' } })).toContain(
      'vars.range: The default of range must be one of its options',
    );
    expect(problems({ vars: { range: '7d', event: 'opened' } })).toContain(
      'vars.event: The default of event must be one of its options, or empty for All',
    );
    expect(problems({ controls: [SPEC.controls[1]] })).toContain(
      'sources.mail.args: {{now-var.range}} needs a range control on range',
    );
    expect(
      problems({ controls: [{ kind: 'range', var: 'range', options: ['soon', '7d'] }, SPEC.controls[1]] }),
    ).toContain('controls.0.options.0: Use a span like 24h, 7d or 30d');
  });

  it('fills {{now-var.range}} from the var, and keeps each range its own call', () => {
    const now = Date.UTC(2026, 10, 8, 12);
    expect(expandArgs({ since: '{{now-var.range}}' }, { now, vars: { range: '24h' } })).toEqual({
      since: '2026-11-07T12:00:00.000Z',
    });
    expect(
      expandArgs({ since: '{{now-var.range}}' }, { now, vars: { range: '7d' }, keepTime: true }),
    ).toEqual({
      since: '{{now-7d}}',
    });
    expect(() => expandArgs({ since: '{{now-var.range}}' }, { now, vars: { range: 'all' } })).toThrow(
      "range isn't a span like 24h or 7d",
    );
  });

  it('binds filter values to vars; an empty value keeps every row', () => {
    const data = { source: 'mail', filter: { last_event: '{{var.event}}', kind: 'email' } };
    expect(bindDataVars(data, { event: 'bounced' })).toEqual({
      source: 'mail',
      filter: { last_event: 'bounced', kind: 'email' },
    });
    expect(bindDataVars(data, { event: '' })).toEqual({ source: 'mail', filter: { kind: 'email' } });
    expect(bindDataVars({ source: 'mail', filter: { e: '{{var.event}}' } }, { event: '' })).toEqual({
      source: 'mail',
    });
  });

  it('a viewer’s choice applies only when a control still offers it', () => {
    const spec = parseDashboardSpec(SPEC);
    expect(effectiveVars(spec, { range: '30d', event: 'bounced' })).toEqual({
      range: '30d',
      event: 'bounced',
    });
    expect(effectiveVars(spec, { range: '90d', event: 'opened', other: 'x' })).toEqual({
      range: '7d',
      event: '',
    });
  });
});

describe('the bar on the engine', () => {
  let database: Database;
  let log: Record<string, unknown>[];
  let clock: number;
  const mcp: McpCaller = {
    server: (_p, id) => (id === 'resend' ? { key: id, displayName: 'Resend', enabled: true } : null),
    listTools: async () => [{ name: 'list-emails', annotations: { readOnlyHint: true } }],
    callTool: async (_p, _s, _t, args) => {
      log.push(args);
      return { text: '', structured: { data: ROWS } };
    },
  };
  beforeEach(() => {
    database = openDatabase({ file: ':memory:' });
    log = [];
    clock = Date.UTC(2026, 10, 8, 12);
  });
  afterEach(() => database.close());

  it('your range changes the call and your filter the rows, kept on this Mac, with no new confirm', async () => {
    const specs = memorySpecSource([{ projectId: 'p1', spec: SPEC }]);
    const d = createDashboards({ database, specs, mcp, now: () => clock });
    await d.approve({ projectId: 'p1', dashboardId: 'email' });
    await d.tick();
    let view = await d.get({ projectId: 'p1', dashboardId: 'email' });
    expect(view.controls.map((c) => [c.control.var, c.value, c.default])).toEqual([
      ['range', '7d', '7d'],
      ['event', '', ''],
    ]);
    expect(view.results.n!.rows[0]).toMatchObject({ value: 3 });
    expect(log.at(-1)).toEqual({ since: '2026-11-01T12:00:00.000Z' });

    view = await d.setView({
      projectId: 'p1',
      dashboardId: 'email',
      vars: { range: '24h', event: 'bounced' },
    });
    expect(view.controls.map((c) => c.value)).toEqual(['24h', 'bounced']);
    expect(view.results.n!.rows[0]).toMatchObject({ value: 1 });
    expect(view.needsApproval).toBe(0);
    // Due at once, and it refreshes with the new range.
    await d.tick();
    expect(log.at(-1)).toEqual({ since: '2026-11-07T12:00:00.000Z' });
    // A new engine on the same database keeps your choice.
    const again = createDashboards({ database, specs, mcp, now: () => clock });
    expect((await again.get({ projectId: 'p1', dashboardId: 'email' })).controls.map((c) => c.value)).toEqual(
      ['24h', 'bounced'],
    );
    // Back to the defaults.
    view = await d.setView({ projectId: 'p1', dashboardId: 'email', vars: { range: null, event: '' } });
    expect(view.controls.map((c) => c.value)).toEqual(['7d', '']);
    await expect(
      d.setView({ projectId: 'p1', dashboardId: 'email', vars: { range: '90d' } }),
    ).rejects.toThrow('Range doesn’t offer 90d.');
    await expect(d.setView({ projectId: 'p1', dashboardId: 'email', vars: { limit: '5' } })).rejects.toThrow(
      'no control for limit',
    );
  });

  it('two dashboards on the same call with different ranges are two calls', async () => {
    const specs = memorySpecSource([
      { projectId: 'p1', spec: SPEC },
      { projectId: 'p1', spec: { ...SPEC, id: 'email-day', vars: { range: '24h', event: '' } } },
    ]);
    const d = createDashboards({ database, specs, mcp, now: () => clock });
    await d.approve({ projectId: 'p1', dashboardId: 'email' });
    await d.approve({ projectId: 'p1', dashboardId: 'email-day' });
    await d.tick();
    expect(log).toHaveLength(2);
  });
});

describe('controls in .strukt/ and in Change with AI', () => {
  let base: string;
  let database: Database;
  beforeEach(() => {
    base = realpathSync(mkdtempSync(join(tmpdir(), 'strukt-controls-')));
    database = openDatabase({ file: ':memory:' });
  });
  afterEach(() => {
    database.close();
    rmSync(base, { recursive: true, force: true });
  });

  it('round-trips the bar and its defaults through the repo’s file, with no viewer choice in it', () => {
    const core = createCore(database, { dataDir: join(base, 'data') });
    const projectId = core.projects.create({ repoPath: base, name: 'web' }).id;
    core.dashboardFiles.save(projectId, SPEC);
    const file = JSON.parse(
      readFileSync(join(base, '.strukt', 'dashboards', 'email.json'), 'utf8'),
    ) as Record<string, unknown>;
    expect(file.vars).toEqual({ range: '7d', event: '' });
    expect(file.controls).toEqual(parseDashboardSpec(SPEC).controls);
    expect(core.dashboardFiles.get(projectId, 'email')).toEqual(parseDashboardSpec(SPEC));
  });

  it('“emails sent during the last 24 hours” is a change of the range default only', () => {
    const before = parseDashboardSpec(SPEC);
    const out = applyDashboardChange(before, {
      add: [],
      remove: [],
      change: [],
      sources: {},
      vars: { range: '24h' },
    });
    expect(out.ok).toBe(true);
    const diff = diffDashboards(before, (out as { spec: typeof before }).spec);
    expect(diff.vars).toEqual([{ name: 'range', before: '7d', after: '24h' }]);
    expect([diff.added, diff.removed, diff.changed, diff.controls, diff.title, diff.refresh]).toEqual([
      [],
      [],
      [],
      false,
      null,
      null,
    ]);
    expect(diff.sources).toEqual({ added: [], removed: [], changed: [] });
    // A default the control doesn't offer is refused.
    const bad = applyDashboardChange(before, {
      add: [],
      remove: [],
      change: [],
      sources: {},
      vars: { range: '2d' },
    });
    expect(bad).toEqual({
      ok: false,
      errors: ['vars.range: The default of range must be one of its options'],
    });
  });
});
