/** Copying a dashboard between a project and Home: sources name their project in Home only. */
import { parseDashboardSpec, type DashboardSpec } from '@strukt/shared';
import { describe, expect, it } from 'vitest';
import {
  copyTargetsOf,
  createDashboardCopier,
  freeDashboardId,
  remapForCopy,
  type DashboardCopyFiles,
} from '../src';

const widget = (source: string, x = 0) => ({
  id: `w-${source}`,
  type: 'stat' as const,
  x,
  y: 0,
  w: 3,
  h: 1,
  data: { source, reduce: 'count' as const },
  props: { label: source },
});

const spec = (sources: Record<string, Record<string, unknown>>, id = 'deploys'): DashboardSpec =>
  parseDashboardSpec({
    version: 1,
    id,
    title: 'Deploys',
    sources: Object.fromEntries(
      Object.entries(sources).map(([k, v]) => [k, { tool: 'list', read: { from: 'structured' }, ...v }]),
    ),
    widgets: Object.keys(sources).map((k, i) => widget(k, i * 3)),
  });

function memoryFiles(initial: { scope: string | null; spec: DashboardSpec }[] = []) {
  const store = new Map<string, DashboardSpec>();
  const key = (p: string | null, id: string) => `${p ?? '@'}/${id}`;
  for (const i of initial) store.set(key(i.scope, i.spec.id), i.spec);
  const files: DashboardCopyFiles = {
    get: (p, id) => store.get(key(p, id)) ?? null,
    ids: (p) => [...store.keys()].filter((k) => k.startsWith(`${p ?? '@'}/`)).map((k) => k.split('/')[1]!),
    save: (p, s) => {
      const parsed = parseDashboardSpec(s);
      store.set(key(p, parsed.id), parsed);
      return parsed;
    },
  };
  return { files, store, key };
}

describe('copying a dashboard', () => {
  it('into Home names the project on every source', () => {
    const out = remapForCopy(spec({ web: { server: 'hosting' }, ci: { server: 'builds' } }), 'p1', null);
    expect(out.sources.web).toMatchObject({ server: 'hosting', project: 'p1' });
    expect(out.sources.ci).toMatchObject({ server: 'builds', project: 'p1' });
  });

  it('into a project drops its own name and keeps app-wide servers', () => {
    const home = spec({ web: { server: 'hosting', project: 'p1' }, status: { server: 'status' } });
    const out = remapForCopy(home, null, 'p1');
    expect(out.sources.web).not.toHaveProperty('project');
    expect(out.sources.status).toEqual(home.sources.status);
    // The original is left as it was.
    expect(home.sources.web!.project).toBe('p1');
  });

  it("refuses a source of another project's server, and copies within one scope", () => {
    const home = spec({
      web: { server: 'hosting', project: 'p1' },
      api: { server: 'hosting', project: 'p2' },
    });
    expect(() => remapForCopy(home, null, 'p1')).toThrow(/api reads a server of another project/);
    expect(() => remapForCopy(home, null, null)).toThrow(/between a project and Home/);
    expect(() => remapForCopy(home, 'p1', 'p2')).toThrow(/between a project and Home/);
  });

  it('works out which projects an app dashboard can go to', () => {
    expect(copyTargetsOf(spec({ s: { server: 'status' } }))).toEqual({ any: true });
    expect(copyTargetsOf(spec({ a: { server: 'x', project: 'p1' }, s: { server: 'status' } }))).toEqual({
      only: 'p1',
    });
    expect(
      copyTargetsOf(spec({ a: { server: 'x', project: 'p1' }, b: { server: 'x', project: 'p2' } })),
    ).toEqual({ none: true });
  });

  it('picks a free id', () => {
    expect(freeDashboardId('deploys', [])).toBe('deploys');
    expect(freeDashboardId('deploys', ['deploys', 'deploys-2'])).toBe('deploys-3');
    expect(freeDashboardId('a'.repeat(48), ['a'.repeat(48)])).toBe(`${'a'.repeat(46)}-2`);
  });

  it('saves the copy in the other scope under a free id, both ways', () => {
    const { files, store, key } = memoryFiles([
      { scope: 'p1', spec: spec({ web: { server: 'hosting' } }) },
      { scope: null, spec: spec({ other: { server: 'status' } }) },
    ]);
    const copier = createDashboardCopier(files);
    const toHome = copier.copy({ from: 'p1', to: null, dashboardId: 'deploys' });
    expect(toHome).toEqual({
      from: 'p1',
      to: null,
      dashboardId: 'deploys-2',
      title: 'Deploys',
      path: 'dashboards/deploys-2.json',
      sources: 1,
    });
    expect(store.get(key(null, 'deploys-2'))!.sources.web!.project).toBe('p1');

    const back = copier.copy({ from: null, to: 'p1', dashboardId: 'deploys-2' });
    expect(back).toMatchObject({ dashboardId: 'deploys-2', path: '.strukt/dashboards/deploys-2.json' });
    expect(store.get(key('p1', 'deploys-2'))!.sources.web).not.toHaveProperty('project');
    expect(() => copier.copy({ from: 'p1', to: null, dashboardId: 'nope' })).toThrow(
      /no dashboard called nope/,
    );
  });
});
