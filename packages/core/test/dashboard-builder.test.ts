import { dashboardApprovals, openDatabase, type Database } from '@strukt/db';
import { applyDashboardChange, diffDashboards, parseDashboardSpec } from '@strukt/shared';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  createCore,
  createDashboardBuilder,
  createDashboards,
  projectSpecSource,
  type Core,
  type DashboardBuilder,
  type McpCaller,
  type McpToolInfo,
} from '../src';

const TOOLS: McpToolInfo[] = [
  { name: 'list_deployments', annotations: { readOnlyHint: true } },
  { name: 'get_uptime', annotations: { readOnlyHint: true, destructiveHint: false } },
  { name: 'redeploy', annotations: { readOnlyHint: false } },
  { name: 'purge', annotations: { readOnlyHint: true, destructiveHint: true } },
  { name: 'unmarked' },
  { name: 'list_incidents' },
];

const DEPLOYS = [
  {
    id: 'd1',
    state: 'READY',
    app: 'web',
    url: 'https://example.com/d/d1',
    createdAt: '2026-11-05T10:00:00Z',
  },
  {
    id: 'd2',
    state: 'ERROR',
    app: 'api',
    url: 'https://example.com/d/d2',
    createdAt: '2026-11-05T11:00:00Z',
  },
  {
    id: 'd3',
    state: 'READY',
    app: 'web',
    url: 'https://example.com/d/d3',
    createdAt: '2026-11-06T09:00:00Z',
  },
];

const SPEC = {
  version: 1,
  id: 'deploys',
  title: 'Deploys',
  sources: {
    deploys: {
      server: 'hosting',
      tool: 'list_deployments',
      args: { limit: 20 },
      read: { from: 'structured', path: '$.deployments' },
      link: 'url',
    },
  },
  widgets: [
    {
      id: 'failed',
      type: 'stat',
      x: 0,
      y: 0,
      w: 3,
      h: 1,
      data: { source: 'deploys', filter: { state: 'ERROR' }, reduce: 'count' },
      props: { label: 'Failed deploys', value: 'value' },
    },
    {
      id: 'recent',
      type: 'list',
      x: 3,
      y: 0,
      w: 9,
      h: 3,
      data: { source: 'deploys', sort: { field: 'createdAt' }, limit: 10 },
      props: { label: 'Recent deploys', title: 'id', meta: 'app' },
    },
  ],
};

let base: string;
let database: Database;
let core: Core;
let builder: DashboardBuilder;
let dashboards: ReturnType<typeof createDashboards>;
let called: string[];
let projectId: string;
/** The project each call went through (null: an app-wide server). */
let through: (string | null)[];

beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'strukt-builder-')));
  database = openDatabase({ file: ':memory:' });
  core = createCore(database, { dataDir: join(base, 'data') });
  projectId = core.projects.create({ repoPath: base, name: 'web' }).id;
  called = [];
  through = [];
  const mcp: McpCaller = {
    server: (_p, id) => (id === 'hosting' ? { key: id, displayName: 'Hosting', enabled: true } : null),
    listTools: async () => TOOLS,
    callTool: async (p, _s, tool) => {
      called.push(tool);
      through.push(p);
      if (tool === 'list_deployments') return { text: '', structured: { deployments: DEPLOYS } };
      if (tool === 'get_uptime') return { text: '', structured: { uptime: 99.9 } };
      if (tool === 'list_incidents') return { text: '', structured: { incidents: [{ id: 'i1' }] } };
      return { text: 'did something' };
    },
  };
  dashboards = createDashboards({
    database,
    specs: projectSpecSource({
      files: core.dashboardFiles,
      projectIds: () => [projectId],
      app: {
        list: () => core.appDashboardFiles.list().map((f) => ({ projectId: null, id: f.id, spec: f.spec })),
      },
    }),
    mcp,
  });
  builder = createDashboardBuilder({
    dashboards,
    files: {
      get: (p, id) => (p === null ? core.appDashboardFiles.get(id) : core.dashboardFiles.get(p, id)),
      save: (p, spec) => (p === null ? core.appDashboardFiles.save(spec) : core.dashboardFiles.save(p, spec)),
    },
    now: () => 1000,
  });
});
afterEach(() => {
  database.close();
  rmSync(base, { recursive: true, force: true });
});

const approvals = () => database.db.select().from(dashboardApprovals).all();

describe('the dashboard builder', () => {
  it('builds an app dashboard for Home: each source reaches its own project, saved on this Mac', async () => {
    const spec = {
      ...SPEC,
      id: 'prod',
      sources: { deploys: { ...SPEC.sources.deploys, project: projectId } },
    };
    const plan = await builder.preview({ projectId: null, spec });
    expect(plan.projectId).toBeNull();
    expect(through).toEqual([projectId]);
    const built = await builder.build({ projectId: null, spec });
    expect(built).toMatchObject({ projectId: null, dashboardId: 'prod', approved: ['deploys'] });
    expect(core.appDashboardFiles.get('prod')?.sources.deploys?.project).toBe(projectId);
    expect(core.dashboardFiles.list(projectId)).toEqual([]);
    const change = await builder.previewChange({ projectId: null, dashboardId: 'prod', title: 'Production' });
    expect(change.diff).toBeTruthy();
    await expect(builder.previewChange({ projectId, dashboardId: 'prod', title: 'x' })).rejects.toThrow(
      /in this project/,
    );
  });

  it('gives the agent the widget catalog and the spec’s rules', () => {
    const c = builder.catalog();
    expect(c.widgets.map((w) => w.kind)).toContain('stat');
    expect(c.spec.rules.join(' ')).toMatch(/read-only/);
    expect(JSON.stringify(c)).not.toContain('undefined');
  });

  it('samples a read-only tool once and saves nothing', async () => {
    const out = await builder.sample({ projectId, source: SPEC.sources.deploys });
    expect(out).toMatchObject({ total: 3, error: null, refused: false });
    expect(out.rows[0]).toMatchObject({ id: 'd1', _link: 'https://example.com/d/d1' });
    expect(called).toEqual(['list_deployments']);
    expect(core.dashboardFiles.list(projectId)).toEqual([]);
    expect(approvals()).toEqual([]);
  });

  it.each(['redeploy', 'purge', 'unmarked'])('never samples %s, which isn’t read-only', async (tool) => {
    const out = await builder.sample({
      projectId,
      source: { server: 'hosting', tool, read: { from: 'text-json' } },
    });
    expect(out.refused).toBe(true);
    expect(out.error).toMatch(/refresh never calls it|sampled only after you allow/);
    expect(called).toEqual([]);
  });

  it('previews a plan: the exact calls, calls per hour and each widget on the sampled rows', async () => {
    const plan = await builder.preview({ projectId, spec: SPEC });
    expect(plan.calls).toMatchObject([
      { id: 'deploys', server: 'hosting', tool: 'list_deployments', args: { limit: 20 }, callsPerHour: 12 },
    ]);
    expect(plan.callsPerHour).toBe(12);
    expect(plan.results.failed!.rows).toMatchObject([{ value: 1 }]);
    expect(plan.results.recent!.rows.map((r) => r.id)).toEqual(['d3', 'd2', 'd1']);
    expect(core.dashboardFiles.list(projectId)).toEqual([]);
  });

  it('bounces an invalid proposal with every problem and shows nothing', async () => {
    const bad = {
      ...SPEC,
      widgets: [
        { ...SPEC.widgets[0], props: { label: 'x', value: 'value', format: 'pie' } },
        { ...SPEC.widgets[1], x: 0 },
      ],
    };
    const error = await builder.preview({ projectId, spec: bad }).catch((e: Error) => e);
    expect(error).toBeInstanceOf(Error);
    const message = (error as Error).message;
    expect(message).toMatch(/widgets\.0\.props\.format/);
    expect(message).toMatch(/nothing was shown to the user/);
    // Once each widget is valid, the layout is checked too.
    await expect(
      builder.preview({
        projectId,
        spec: { ...SPEC, widgets: [SPEC.widgets[0], { ...SPEC.widgets[1], x: 0 }] },
      }),
    ).rejects.toThrow(/widgets\.1: Overlaps failed/);
    expect(called).toEqual([]);
  });

  it('bounces a plan with a source that isn’t read-only, without calling it', async () => {
    const spec = {
      ...SPEC,
      sources: { deploys: { ...SPEC.sources.deploys, tool: 'redeploy' } },
    };
    await expect(builder.preview({ projectId, spec })).rejects.toThrow(
      /sources\.deploys: redeploy isn't marked read-only/,
    );
    expect(called).toEqual([]);
  });

  it('builds on confirm: saves the spec and approves exactly its calls', async () => {
    const built = await builder.build({ projectId, spec: SPEC });
    expect(built).toMatchObject({ dashboardId: 'deploys', approved: ['deploys'], refused: [] });
    expect(core.dashboardFiles.get(projectId, 'deploys')?.title).toBe('Deploys');
    expect(approvals().map((a) => [a.dashboardId, a.sourceId])).toEqual([['deploys', 'deploys']]);
    // A second build with the same id is refused; a plan for it says to change it instead.
    await expect(builder.build({ projectId, spec: SPEC })).rejects.toThrow(/already exists/);
    await expect(builder.preview({ projectId, spec: SPEC })).rejects.toThrow(/dashboardBuilder_change/);
  });

  it('changes a dashboard as a diff of widgets, saved only when applied', async () => {
    await builder.build({ projectId, spec: SPEC });
    const ops = {
      projectId,
      dashboardId: 'deploys',
      remove: ['failed'],
      change: [{ ...SPEC.widgets[1], props: { label: 'Latest deploys', title: 'id', meta: 'state' } }],
      add: [
        {
          id: 'uptime',
          type: 'stat',
          x: 0,
          y: 0,
          w: 3,
          h: 1,
          data: { source: 'uptime' },
          props: { label: 'Uptime', value: 'uptime', format: 'percent' },
        },
      ],
      sources: { uptime: { server: 'hosting', tool: 'get_uptime', read: { from: 'structured' } } },
    };
    const p = await builder.previewChange(ops);
    expect(p.diff.added.map((w) => w.id)).toEqual(['uptime']);
    expect(p.diff.removed.map((w) => w.id)).toEqual(['failed']);
    const label = (w: { props: unknown }) => (w.props as { label?: string }).label;
    expect(p.diff.changed.map((c) => [label(c.before), label(c.after), c.parts])).toEqual([
      ['Recent deploys', 'Latest deploys', ['props']],
    ]);
    expect(p.diff.sources.added).toEqual(['uptime']);
    expect(p.results.uptime!.rows).toEqual([{ uptime: 99.9 }]);
    // Nothing changed yet.
    expect(core.dashboardFiles.get(projectId, 'deploys')?.widgets.map((w) => w.id)).toEqual([
      'failed',
      'recent',
    ]);
    const applied = await builder.change(ops);
    expect(applied.approved.sort()).toEqual(['deploys', 'uptime']);
    expect(core.dashboardFiles.get(projectId, 'deploys')?.widgets.map((w) => w.id)).toEqual([
      'recent',
      'uptime',
    ]);
  });

  it('bounces a change that names missing widgets or changes nothing', async () => {
    await builder.build({ projectId, spec: SPEC });
    await expect(
      builder.previewChange({ projectId, dashboardId: 'deploys', remove: ['nope'] }),
    ).rejects.toThrow(/no widget called nope/);
    await expect(builder.previewChange({ projectId, dashboardId: 'deploys' })).rejects.toThrow(
      /changes nothing/,
    );
    await expect(
      builder.previewChange({ projectId, dashboardId: 'deploys', add: [{ id: 'x', type: 'pie' }] }),
    ).rejects.toThrow(/add\.0 \(x\)/);
  });
});

describe('dashboard diffs', () => {
  it('reads added, removed and changed widgets and sources', () => {
    const before = parseDashboardSpec(SPEC);
    const out = applyDashboardChange(before, {
      add: [],
      remove: [],
      change: [{ ...SPEC.widgets[0], h: 2 }],
      sources: {},
      title: 'Deploys and more',
    });
    expect(out.ok).toBe(true);
    const d = diffDashboards(before, (out as { spec: typeof before }).spec);
    expect(d.changed.map((c) => c.parts)).toEqual([['place']]);
    expect(d.title).toEqual({ before: 'Deploys', after: 'Deploys and more' });
    expect(d.added).toEqual([]);
  });

  describe('a lookup tool its server does not mark', () => {
    const withIncidents = {
      ...SPEC,
      id: 'incidents',
      sources: {
        ...SPEC.sources,
        incidents: {
          server: 'hosting',
          tool: 'list_incidents',
          read: { from: 'structured', path: '$.incidents' },
        },
      },
      widgets: [
        ...SPEC.widgets,
        {
          id: 'open',
          type: 'stat',
          x: 0,
          y: 3,
          w: 3,
          h: 1,
          data: { source: 'incidents', reduce: 'count' },
          props: { label: 'Open incidents' },
        },
      ],
    };

    it('is proposed unsampled, as Asks first, and waits for your allow once built', async () => {
      const plan = await builder.preview({ projectId, spec: withIncidents });
      expect(plan.calls.find((c) => c.id === 'incidents')).toMatchObject({ asksFirst: true, total: 0 });
      expect(plan.calls.find((c) => c.id === 'deploys')?.asksFirst).toBeUndefined();
      expect(called).toEqual(['list_deployments']);
      const built = await builder.build({ projectId, spec: withIncidents });
      expect(built).toMatchObject({ approved: ['deploys'], refused: [], waiting: ['incidents'] });
    });

    it('is sampled once you allowed that exact call, and a later confirm keeps your allow', async () => {
      await builder.build({ projectId, spec: withIncidents });
      const ref = { projectId, dashboardId: 'incidents', sourceId: 'incidents' };
      const card = await dashboards.unmarkedCall(ref);
      await dashboards.allowUnmarked({ ...ref, hash: card.hash });
      const out = await builder.sample({ projectId, source: withIncidents.sources.incidents });
      expect(out).toMatchObject({ refused: false, total: 1 });
      expect(called).toContain('list_incidents');
      // Confirming the dashboard's calls again leaves the allowed call as you allowed it.
      await dashboards.approve({ projectId, dashboardId: 'incidents' });
      expect((await dashboards.unmarkedCall(ref)).allowed).toBe(true);
    });

    it('never proposes an unmarked tool whose name does not read like a lookup', async () => {
      const spec = {
        ...withIncidents,
        sources: {
          ...withIncidents.sources,
          incidents: { ...withIncidents.sources.incidents, tool: 'unmarked' },
        },
      };
      await expect(builder.preview({ projectId, spec })).rejects.toThrow(/doesn't read like a lookup/);
    });
  });
});
