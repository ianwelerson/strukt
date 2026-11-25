/**
 * Sharing dashboards (ADR 0032). Home's dashboards in a repo the team connects: two Macs (two
 * isolated homes) on one bare remote and one fake code host. A's change waits on A's Mac, becomes
 * a draft PR once A shares it, and reaches B after the merge and B's fetch. Per-viewer choices
 * and secrets never reach the repo. Project dashboards: a structural change to a committed one
 * goes into a space with a brief, a small edit stays in the main checkout.
 */
import { openDatabase, type Database } from '@strukt/db';
import { git } from '@strukt/git';
import { ProviderRegistry } from '@strukt/providers';
import { createFakeCodeHost } from '@strukt/providers/testing';
import { type DashboardSpecInput } from '@strukt/shared';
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
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createCore, createDashboards, type Core, type McpCaller } from '../src';

const REMOTE_NAME = 'git@fakehost.invalid:acme/web.git';

const spec = (over: Partial<DashboardSpecInput> = {}, project?: string): DashboardSpecInput => ({
  version: 1,
  id: 'prod',
  title: 'Production',
  vars: { range: '7d' },
  controls: [{ kind: 'range', var: 'range', options: ['24h', '7d'] }],
  sources: {
    deploys: {
      server: 'hosting',
      tool: 'list_deployments',
      args: { since: '{{now-var.range}}' },
      read: { from: 'structured', path: '$.items' },
      ...(project ? { project } : {}),
    },
  },
  widgets: [
    {
      id: 'count',
      type: 'stat',
      x: 0,
      y: 0,
      w: 3,
      h: 1,
      data: { source: 'deploys', reduce: 'count' },
      props: { label: 'Deploys' },
    },
  ],
  ...over,
});

let base: string;
let remote: string;
let homeBefore: string | undefined;
const run = (cwd: string, ...args: string[]) => git(args, { cwd });

beforeEach(async () => {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'strukt-share-')));
  homeBefore = process.env.HOME;
  process.env.HOME = base;
  process.env.GIT_CONFIG_NOSYSTEM = '1';
  writeFileSync(join(base, '.gitconfig'), `[user]\n\tname = Strukt Test\n\temail = test@strukt.invalid\n`);
  remote = join(base, 'dashboards.git');
  await run(base, 'init', '-q', '--bare', '-b', 'main', remote);
});

afterEach(() => {
  process.env.HOME = homeBefore;
  delete process.env.GIT_CONFIG_NOSYSTEM;
  rmSync(base, { recursive: true, force: true });
});

/** One Mac: its own data folder, database and project for the same repo. */
async function mac(name: string, host: ReturnType<typeof createFakeCodeHost>) {
  const dataDir = join(base, name, 'data');
  const repoPath = join(base, name, 'web');
  mkdirSync(dataDir, { recursive: true });
  mkdirSync(repoPath, { recursive: true });
  await run(repoPath, 'init', '-q', '-b', 'main');
  const database: Database = openDatabase({ file: ':memory:' });
  const registry = new ProviderRegistry().register(
    { kind: 'code_host', id: host.id, displayName: 'Fake host', auth: 'none', tested: true },
    host,
  );
  const core: Core = createCore(database, { providers: registry, dataDir });
  const project = core.projects.create({ repoPath, name: 'web', remoteUrl: REMOTE_NAME });
  return { core, database, project, dataDir };
}

/** Merges a PR's branch into main on the remote, as a teammate would on the code host. */
async function mergeOnRemote(branch: string) {
  const work = join(base, `merge-${Date.now()}`);
  await run(base, 'clone', '-q', remote, work);
  await run(work, 'merge', '-q', '--no-ff', '-m', `Merge ${branch}`, `origin/${branch}`);
  await run(work, 'push', '-q', 'origin', 'main');
  rmSync(work, { recursive: true, force: true });
}

const remoteFile = async (ref: string, file: string) =>
  git(['show', `${ref}:${file}`], { cwd: remote }).catch(() => null);

describe('Home dashboards shared in a repo', () => {
  it('A’s change becomes a draft PR, and B gets it after the merge and a fetch', async () => {
    const host = createFakeCodeHost({
      repos: [
        {
          host: 'fakehost',
          owner: 'acme',
          name: 'dashboards',
          description: null,
          private: true,
          fork: false,
          archived: false,
          url: 'https://fakehost.invalid/acme/dashboards',
          defaultBranch: 'main',
          updatedAt: null,
        },
      ],
      cloneUrlOf: () => remote,
    });
    const a = await mac('a', host);
    const b = await mac('b', host);
    try {
      // A had a dashboard on this Mac before connecting: it waits to be shared.
      a.core.appDashboardFiles.save(spec({ id: 'mine', title: 'Mine' }, a.project.id));
      const connected = await a.core.homeDashboards.connect(
        { repo: 'acme/dashboards', confirmed: true },
        a.core.appDashboardFiles.local,
      );
      expect(connected).toMatchObject({ connected: true, repo: { owner: 'acme', name: 'dashboards' } });
      expect(connected.path).toBe(join(a.dataDir, 'home-dashboards'));
      // The empty repo got a first commit, so PRs have a base.
      expect(await remoteFile('main', 'README.md')).toContain('Home dashboards');
      expect(connected.changes).toMatchObject([{ dashboardId: 'mine', state: 'local', kind: 'added' }]);
      await b.core.homeDashboards.connect({ repo: 'acme/dashboards', confirmed: true });
      expect(b.core.appDashboardFiles.list()).toEqual([]);

      // A saves a dashboard: it shows on A's Mac at once, and nowhere else yet.
      a.core.appDashboardFiles.save(spec({}, a.project.id));
      expect(a.core.appDashboardFiles.list().map((f) => [f.id, f.change?.state])).toEqual([
        ['mine', 'local'],
        ['prod', 'local'],
      ]);
      expect(await remoteFile('main', 'dashboards/prod.json')).toBeNull();

      // A confirms sharing it: a branch, a push and a draft PR. Nothing else.
      const shared = await a.core.homeDashboards.share({ dashboardId: 'prod', confirmed: true });
      expect(shared).toMatchObject({
        state: 'in_review',
        branch: 'strukt/dashboards/prod',
        pr: { number: 1 },
      });
      expect(host.prs[0]).toMatchObject({ draft: true, head: 'strukt/dashboards/prod', base: 'main' });
      const methods = host.calls.map((c) => c.method);
      expect(methods).toContain('createDraftPr');
      expect(methods).not.toContain('markReady');
      expect(methods).not.toContain('postReview');
      const committed = JSON.parse((await remoteFile('strukt/dashboards/prod', 'dashboards/prod.json'))!) as {
        sources: { deploys: { project: string } };
      };
      // In the repo the project is named by repo and app folder, never by this Mac's id.
      expect(committed.sources.deploys.project).toBe('web');
      expect(JSON.parse((await remoteFile('strukt/dashboards/prod', 'projects.json'))!)).toEqual({
        version: 1,
        projects: { web: { app: '.', repo: 'acme/web' } },
      });
      expect(await remoteFile('main', 'dashboards/prod.json')).toBeNull();

      // Before the merge, B's fetch changes nothing.
      await b.core.homeDashboards.fetch();
      expect(b.core.appDashboardFiles.list()).toEqual([]);

      // A teammate merges the PR on the code host. B fetches and gets it, mapped to B's project.
      await mergeOnRemote('strukt/dashboards/prod');
      host.prs[0]!.state = 'merged';
      const fetched = await b.core.homeDashboards.fetch();
      expect(fetched.moved).toBe(true);
      const got = b.core.appDashboardFiles.get('prod');
      expect(got?.title).toBe('Production');
      expect(got?.sources.deploys?.project).toBe(b.project.id);
      expect(b.core.appDashboardFiles.list().find((f) => f.id === 'prod')?.change).toBeUndefined();

      // A's change is merged: once A fetches, it is no longer waiting.
      await a.core.homeDashboards.fetch();
      expect(a.core.homeDashboards.status().changes.map((c) => c.dashboardId)).toEqual(['mine']);
      expect(a.core.appDashboardFiles.get('prod')?.sources.deploys?.project).toBe(a.project.id);

      // Disconnecting goes back to the dashboards on this Mac.
      a.core.homeDashboards.disconnect({ confirmed: true });
      expect(a.core.appDashboardFiles.list().map((f) => f.id)).toEqual(['mine']);
      expect(existsSync(join(a.dataDir, 'home-dashboards'))).toBe(false);
    } finally {
      for (const m of [a, b]) {
        await m.core.shutdown();
        m.database.close();
      }
    }
  });

  it('never commits a viewer’s range or anything that looks like a key', async () => {
    const host = createFakeCodeHost({ cloneUrl: remote });
    const a = await mac('a', host);
    try {
      await a.core.homeDashboards.connect({ repo: 'acme/dashboards', confirmed: true });
      a.core.appDashboardFiles.save(spec({}, a.project.id));
      await a.core.homeDashboards.share({ dashboardId: 'prod', confirmed: true });
      await mergeOnRemote('strukt/dashboards/prod');
      host.prs[0]!.state = 'merged';
      await a.core.homeDashboards.fetch();
      expect(a.core.homeDashboards.status().changes).toEqual([]);

      // A viewer's range stays in this Mac's database: no change, nothing to share.
      const mcp: McpCaller = {
        server: (_p, id) => (id === 'hosting' ? { key: id, displayName: 'Hosting', enabled: true } : null),
        listTools: async () => [{ name: 'list_deployments', annotations: { readOnlyHint: true } }],
        callTool: async () => ({ text: '', structured: { items: [] } }),
      };
      const engine = createDashboards({
        database: a.database,
        specs: {
          list: () =>
            a.core.appDashboardFiles.list().map((f) => ({ projectId: null, id: f.id, spec: f.spec })),
        },
        mcp,
      });
      await engine.setView({ projectId: null, dashboardId: 'prod', vars: { range: '24h' } });
      expect(a.core.homeDashboards.status().changes).toEqual([]);
      const before = (await git(['for-each-ref', '--format=%(refname)'], { cwd: remote })).trim();

      // A text widget with a token pasted in: refused, nothing committed or pushed.
      const leaked = spec(
        {
          widgets: [
            ...(spec().widgets as never[]),
            {
              id: 'note',
              type: 'text',
              x: 3,
              y: 0,
              w: 3,
              h: 1,
              props: { markdown: 'Deploy key: ghp_abcdefghijklmnopqrstuvwxyz0123456789' }, // strukt:allow-secret
            },
          ],
        },
        a.project.id,
      );
      a.core.appDashboardFiles.save(leaked);
      await expect(a.core.homeDashboards.share({ dashboardId: 'prod', confirmed: true })).rejects.toThrow(
        /looks like a key or token/,
      );
      expect((await git(['for-each-ref', '--format=%(refname)'], { cwd: remote })).trim()).toBe(before);
      expect(host.prs).toHaveLength(1);
    } finally {
      await a.core.shutdown();
      a.database.close();
    }
  });

  it('says plainly when the default branch changed the same dashboard, and settles it', async () => {
    const host = createFakeCodeHost({ cloneUrl: remote });
    const a = await mac('a', host);
    const b = await mac('b', host);
    try {
      await a.core.homeDashboards.connect({ repo: 'acme/dashboards', confirmed: true });
      await b.core.homeDashboards.connect({ repo: 'acme/dashboards', confirmed: true });
      a.core.appDashboardFiles.save(spec({}, a.project.id));
      await a.core.homeDashboards.share({ dashboardId: 'prod', confirmed: true });
      await mergeOnRemote('strukt/dashboards/prod');
      host.prs[0]!.state = 'merged';
      await a.core.homeDashboards.fetch();
      await b.core.homeDashboards.fetch();

      // Both change it. B's merges first.
      a.core.appDashboardFiles.save(spec({ title: 'Production, A' }, a.project.id));
      await a.core.homeDashboards.share({ dashboardId: 'prod', confirmed: true });
      b.core.appDashboardFiles.save(spec({ title: 'Production, B' }, b.project.id));
      const fromB = await b.core.homeDashboards.share({ dashboardId: 'prod', confirmed: true });
      expect(fromB).toMatchObject({ state: 'in_review', branch: 'strukt/dashboards/prod-3' });
      await mergeOnRemote(fromB.branch!);
      host.prs.find((p) => p.head === fromB.branch)!.state = 'merged';

      await a.core.homeDashboards.fetch();
      expect(a.core.homeDashboards.status().changes).toMatchObject([
        { dashboardId: 'prod', state: 'conflict' },
      ]);
      // A's own version stays on A's Mac while it waits.
      expect(a.core.appDashboardFiles.get('prod')?.title).toBe('Production, A');
      await expect(a.core.homeDashboards.share({ dashboardId: 'prod', confirmed: true })).rejects.toThrow(
        /changed on main too/,
      );

      // Keep mine: the PR's branch takes main in a merge that keeps A's file, so it merges cleanly.
      const kept = await a.core.homeDashboards.resolve({
        dashboardId: 'prod',
        keep: 'mine',
        confirmed: true,
      });
      expect(kept).toMatchObject({ state: 'in_review' });
      const branch = kept!.branch!;
      const parents = (await git(['rev-list', '--parents', '-n', '1', branch], { cwd: remote }))
        .trim()
        .split(' ');
      expect(parents).toHaveLength(3);
      expect(JSON.parse((await remoteFile(branch, 'dashboards/prod.json'))!).title).toBe('Production, A');
      await run(remote, 'merge-base', '--is-ancestor', 'main', branch);

      // Or take main's: the change goes and Home shows the branch's version.
      await a.core.homeDashboards.resolve({ dashboardId: 'prod', keep: 'main', confirmed: true });
      expect(a.core.homeDashboards.status().changes).toEqual([]);
      expect(a.core.appDashboardFiles.get('prod')?.title).toBe('Production, B');
    } finally {
      for (const m of [a, b]) {
        await m.core.shutdown();
        m.database.close();
      }
    }
  });
});

describe('project dashboards: structural changes go in a space', () => {
  let repo: string;
  let database: Database;
  let core: Core;

  beforeEach(async () => {
    repo = join(base, 'shop');
    mkdirSync(join(repo, '.strukt', 'dashboards'), { recursive: true });
    await run(repo, 'init', '-q', '-b', 'main');
    writeFileSync(join(repo, '.strukt', 'dashboards', 'prod.json'), `${JSON.stringify(spec(), null, 2)}\n`);
    await run(repo, 'add', '.');
    await run(repo, 'commit', '-qm', 'init');
    database = openDatabase({ file: ':memory:' });
    core = createCore(database, {
      projectConfigInRepo: true,
      spaces: {
        root: join(base, 'spaces'),
        clone: async () => false,
        runCommand: async () => {},
        firstPrompt: async () => undefined,
      },
    });
  });
  afterEach(async () => {
    await core.shutdown();
    database.close();
  });

  it('puts a structural change in the config space with a brief, and keeps small edits in the main checkout', async () => {
    const p = core.projects.create({ repoPath: repo, name: 'shop' });
    const mainFile = () => readFileSync(join(repo, '.strukt', 'dashboards', 'prod.json'), 'utf8');
    const original = mainFile();

    // A new widget: structural. The main checkout stays as it was.
    const bigger = spec({
      widgets: [
        ...(spec().widgets as never[]),
        {
          id: 'latest',
          type: 'list',
          x: 3,
          y: 0,
          w: 9,
          h: 2,
          data: { source: 'deploys', limit: 5 },
          props: { label: 'Latest', title: 'name' },
        },
      ],
    });
    expect(await core.dashboardSpaces.needsSpace(p.id, bigger)).toMatchObject({ kind: 'structural' });
    const saved = await core.dashboardSpaces.save({ projectId: p.id, spec: bigger, confirmed: true });
    expect(saved).toMatchObject({ to: 'space', change: { kind: 'structural', what: ['adds 1 widget'] } });
    // No config space yet: one starts with the change (ADR 0044).
    expect(saved.space).toMatchObject({ branch: 'strukt/config', reused: false, title: 'Project config' });
    expect(core.spaces.get(saved.space!.id).kind).toBe('config');
    expect(mainFile()).toBe(original);
    const space = await core.spaces.settled(saved.space!.id);
    const tree = space.worktreePath!;
    expect(
      JSON.parse(readFileSync(join(tree, '.strukt', 'dashboards', 'prod.json'), 'utf8')).widgets,
    ).toHaveLength(2);
    const brief = readFileSync(join(tree, '.strukt', 'local', 'brief.md'), 'utf8');
    expect(brief).toContain('Commit .strukt/dashboards/prod.json, then open a draft PR.');
    expect(brief).toContain('- Adds 1 widget');
    expect(await run(tree, 'status', '--porcelain')).toContain('.strukt/dashboards/prod.json');

    let changes = await core.dashboardSpaces.list({ projectId: p.id });
    expect(changes).toMatchObject([
      { dashboardId: 'prod', spaceId: space.id, state: 'uncommitted', what: ['adds 1 widget'] },
    ]);
    // Building on it again goes to the same space, even a small edit.
    expect(core.dashboardSpaces.specInSpace(p.id, 'prod')?.widgets).toHaveLength(2);
    const renamed = { ...bigger, title: 'Prod' };
    const again = await core.dashboardSpaces.save({ projectId: p.id, spec: renamed, confirmed: true });
    expect(again).toMatchObject({ to: 'space', space: { id: space.id, reused: true } });

    // Commit, through the existing commit of only that file. Nothing is pushed.
    const committed = await core.dashboardSpaces.commit({
      projectId: p.id,
      dashboardId: 'prod',
      confirmed: true,
    });
    expect(committed.branch).toBe('strukt/config');
    expect((await run(tree, 'log', '-1', '--format=%s')).trim()).toBe('Change the Prod dashboard');
    changes = await core.dashboardSpaces.list({ projectId: p.id });
    expect(changes[0]?.state).toBe('committed');
    expect(mainFile()).toBe(original);
  });

  it('writes a small edit, or a dashboard not committed yet, in the main checkout', async () => {
    const p = core.projects.create({ repoPath: repo, name: 'shop' });
    const moved = spec();
    (moved.widgets[0] as { x: number }).x = 6;
    const out = await core.dashboardSpaces.save({
      projectId: p.id,
      spec: { ...moved, title: 'Prod' },
      confirmed: true,
    });
    expect(out).toMatchObject({ to: 'main', change: { kind: 'small' }, space: null });
    expect(JSON.parse(readFileSync(join(repo, '.strukt', 'dashboards', 'prod.json'), 'utf8')).title).toBe(
      'Prod',
    );
    const fresh = await core.dashboardSpaces.save({
      projectId: p.id,
      spec: spec({ id: 'new-one' }),
      confirmed: true,
    });
    expect(fresh.to).toBe('main');
    expect(await core.dashboardSpaces.needsSpace(p.id, spec({ id: 'new-one', widgets: [] }))).toBeNull();
  });

  it('puts the change in the space you name', async () => {
    const p = core.projects.create({ repoPath: repo, name: 'shop' });
    const mine = await core.spaces.settled(
      (await core.spaces.start({ projectId: p.id, title: 'Checkout work', start: 'blank' })).id,
    );
    const out = await core.dashboardSpaces.save({
      projectId: p.id,
      spec: spec({ refresh: '1h' }),
      spaceId: mine.id,
      confirmed: true,
    });
    expect(out).toMatchObject({ to: 'space', space: { id: mine.id, reused: true } });
    expect(
      JSON.parse(readFileSync(join(mine.worktreePath!, '.strukt', 'dashboards', 'prod.json'), 'utf8'))
        .refresh,
    ).toBe('1h');
    expect(readFileSync(join(mine.worktreePath!, '.strukt', 'local', 'brief.md'), 'utf8')).toContain(
      'Refreshes every 1h',
    );
  });
});
