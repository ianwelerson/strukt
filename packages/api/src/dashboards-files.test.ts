/** D18.8: dashboard spec files over the API: saved in .strukt/, shown in Saved in the repo. */
import { git } from '@strukt/git';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { startTestDaemon, type TestDaemon } from './test-helpers';

let daemon: TestDaemon | undefined;
let base: string | undefined;
afterEach(async () => {
  await daemon?.close();
  daemon = undefined;
  if (base) rmSync(base, { recursive: true, force: true });
  base = undefined;
});

const ENV = { GIT_CONFIG_NOSYSTEM: '1' };
const SPEC = {
  version: 1,
  id: 'deploys',
  title: 'Deploys',
  sources: { web: { server: 'deploy-host', tool: 'list_deployments', read: { from: 'structured' } } },
  widgets: [
    {
      id: 'total',
      type: 'stat',
      x: 0,
      y: 0,
      w: 3,
      h: 1,
      data: { source: 'web', reduce: 'count' },
      props: { label: 'Deploys', link: 'https://example.com/deploys' },
    },
  ],
};

describe('dashboards.files', () => {
  it('refuses a structural change to a committed dashboard, which goes in a space instead', async () => {
    base = realpathSync(mkdtempSync(join(tmpdir(), 'strukt-dash-')));
    const repo = join(base, 'repo');
    mkdirSync(join(repo, '.strukt', 'dashboards'), { recursive: true });
    const run = (...args: string[]) => git(args, { cwd: repo, env: ENV });
    await run('init', '-q', '-b', 'main');
    await run('config', 'user.name', 'T');
    await run('config', 'user.email', 't@example.invalid');
    writeFileSync(join(repo, '.strukt', 'dashboards', 'deploys.json'), JSON.stringify(SPEC));
    await run('add', '.');
    await run('commit', '-qm', 'init');
    daemon = await startTestDaemon({ projectConfigInRepo: true });
    const p = daemon.core.projects.create({ repoPath: repo, name: 'web' });
    const { api } = daemon.client();

    expect(await api.dashboards.files.list.query({ projectId: p.id })).toMatchObject([
      { id: 'deploys', committed: true },
    ]);
    // A rename is a small edit: it is written in the main checkout as before.
    await api.dashboards.files.save.mutate({ projectId: p.id, spec: { ...SPEC, title: 'Releases' } });
    // A new source is structural: never written in the main checkout silently.
    const bigger = {
      ...SPEC,
      sources: {
        ...SPEC.sources,
        api: { server: 'deploy-host', tool: 'list_builds', read: { from: 'structured' } },
      },
    };
    await expect(api.dashboards.files.save.mutate({ projectId: p.id, spec: bigger })).rejects.toThrow(
      /goes in a space for review/,
    );
    expect(
      JSON.parse(readFileSync(join(repo, '.strukt', 'dashboards', 'deploys.json'), 'utf8')),
    ).not.toHaveProperty('sources.api');
    expect(await api.dashboards.changes.list.query({ projectId: p.id })).toEqual([]);
  });

  it('saves a checked spec to .strukt/dashboards, lists it as new in Saved in the repo, and removes it', async () => {
    base = realpathSync(mkdtempSync(join(tmpdir(), 'strukt-dash-')));
    const repo = join(base, 'repo');
    mkdirSync(repo);
    const run = (...args: string[]) => git(args, { cwd: repo, env: ENV });
    await run('init', '-q', '-b', 'main');
    await run('config', 'user.name', 'T');
    await run('config', 'user.email', 't@example.invalid');
    writeFileSync(join(repo, 'README.md'), '# Repo\n');
    await run('add', '.');
    await run('commit', '-qm', 'init');
    daemon = await startTestDaemon({ projectConfigInRepo: true });
    const p = daemon.core.projects.create({ repoPath: repo, name: 'web' });
    const { api } = daemon.client();

    expect(await api.dashboards.files.list.query({ projectId: p.id })).toEqual([]);
    const saved = await api.dashboards.files.save.mutate({ projectId: p.id, spec: SPEC, create: true });
    expect(saved).toMatchObject({ id: 'deploys', refresh: '5m' });
    const file = join(repo, '.strukt', 'dashboards', 'deploys.json');
    expect(JSON.parse(readFileSync(file, 'utf8'))).toMatchObject({ id: 'deploys', title: 'Deploys' });
    const status = await api.repoConfig.status.query({ projectId: p.id });
    expect(status.files.find((f) => f.path === 'dashboards/deploys.json')).toMatchObject({
      what: 'Dashboard: Deploys',
      state: 'new',
    });

    // A new one never writes over a file that is there; a save of the same id updates it.
    await expect(
      api.dashboards.files.save.mutate({ projectId: p.id, spec: SPEC, create: true }),
    ).rejects.toThrow(/already in this project/);
    await api.dashboards.files.save.mutate({ projectId: p.id, spec: { ...SPEC, title: 'Releases' } });
    expect((await api.dashboards.files.list.query({ projectId: p.id }))[0]).toMatchObject({
      title: 'Releases',
    });

    // Links that aren't http(s) never reach the file.
    const bad = {
      ...SPEC,
      widgets: [{ ...SPEC.widgets[0]!, props: { label: 'x', link: 'javascript:alert(1)' } }],
    };
    await expect(api.dashboards.files.save.mutate({ projectId: p.id, spec: bad })).rejects.toThrow(/http/);

    await api.dashboards.files.remove.mutate({ projectId: p.id, id: 'deploys' });
    expect(existsSync(file)).toBe(false);
  });

  it("keeps Home's app dashboards in the data folder, never in a repo", async () => {
    base = realpathSync(mkdtempSync(join(tmpdir(), 'strukt-dash-app-')));
    daemon = await startTestDaemon({ dataDir: base });
    const { api } = daemon.client();
    const p = daemon.core.projects.create({ repoPath: join(base, 'web'), name: 'web' });
    const app = {
      ...SPEC,
      id: 'prod',
      title: 'Production',
      sources: {
        web: { ...SPEC.sources.web, project: p.id },
        tickets: { server: 'tickets', tool: 'search', read: { from: 'structured' } },
      },
    };

    expect(await api.dashboards.files.list.query({ projectId: null })).toEqual([]);
    expect(await api.dashboards.files.list.query({})).toEqual([]);
    const saved = await api.dashboards.files.save.mutate({ projectId: null, spec: app, create: true });
    expect(saved.sources.web).toMatchObject({ project: p.id });
    const file = join(base, 'dashboards', 'prod.json');
    expect(JSON.parse(readFileSync(file, 'utf8'))).toMatchObject({ id: 'prod', title: 'Production' });
    expect(existsSync(join(base, 'web', '.strukt'))).toBe(false);
    await expect(
      api.dashboards.files.save.mutate({ projectId: null, spec: app, create: true }),
    ).rejects.toThrow(/already in Home/);
    await api.dashboards.files.save.mutate({
      projectId: null,
      spec: { ...app, title: 'Prod, all projects' },
    });
    expect(await api.dashboards.files.list.query({ projectId: null })).toMatchObject([
      { id: 'prod', title: 'Prod, all projects', path: 'dashboards/prod.json' },
    ]);
    // A spec that isn't valid never reaches the folder; a broken file shows why.
    await expect(
      api.dashboards.files.save.mutate({ projectId: null, spec: { ...app, version: 9 } }),
    ).rejects.toThrow();
    writeFileSync(join(base, 'dashboards', 'broken.json'), '{ not json');
    expect((await api.dashboards.files.list.query({ projectId: null }))[0]).toMatchObject({
      id: 'broken',
      spec: null,
      problem: 'Not valid JSON.',
    });

    await api.dashboards.files.remove.mutate({ projectId: null, id: 'prod' });
    expect(existsSync(file)).toBe(false);
  });

  it('copies a dashboard from a project into Home and back, remapping each source', async () => {
    base = realpathSync(mkdtempSync(join(tmpdir(), 'strukt-dash-copy-')));
    const repo = join(base, 'repo');
    mkdirSync(repo);
    const run = (...args: string[]) => git(args, { cwd: repo, env: ENV });
    await run('init', '-q', '-b', 'main');
    await run('config', 'user.name', 'T');
    await run('config', 'user.email', 't@example.invalid');
    writeFileSync(join(repo, 'README.md'), '# Repo\n');
    await run('add', '.');
    await run('commit', '-qm', 'init');
    daemon = await startTestDaemon({ dataDir: join(base, 'data'), projectConfigInRepo: true });
    const p = daemon.core.projects.create({ repoPath: repo, name: 'web' });
    const { api } = daemon.client();
    await api.dashboards.files.save.mutate({ projectId: p.id, spec: SPEC, create: true });

    const toHome = await api.dashboards.files.copy.mutate({ from: p.id, to: null, dashboardId: 'deploys' });
    expect(toHome).toMatchObject({ dashboardId: 'deploys', path: 'dashboards/deploys.json', sources: 1 });
    const inHome = await api.dashboards.files.list.query({ projectId: null });
    expect(inHome[0]!.spec!.sources.web).toMatchObject({ server: 'deploy-host', project: p.id });
    expect(existsSync(join(base, 'data', 'dashboards', 'deploys.json'))).toBe(true);

    // Back into the project: the id is taken there, so the copy gets a free one.
    const back = await api.dashboards.files.copy.mutate({ from: null, to: p.id, dashboardId: 'deploys' });
    expect(back).toMatchObject({ dashboardId: 'deploys-2', path: '.strukt/dashboards/deploys-2.json' });
    const written = JSON.parse(readFileSync(join(repo, '.strukt', 'dashboards', 'deploys-2.json'), 'utf8'));
    expect(written.sources.web).not.toHaveProperty('project');

    // Another project's server never goes into this project's dashboard.
    await api.dashboards.files.save.mutate({
      projectId: null,
      spec: { ...SPEC, id: 'mixed', sources: { web: { ...SPEC.sources.web, project: 'prj_other' } } },
    });
    await expect(
      api.dashboards.files.copy.mutate({ from: null, to: p.id, dashboardId: 'mixed' }),
    ).rejects.toThrow(/another project/);
  });
});
