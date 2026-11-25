import { git } from '@strukt/git';
import { openDatabase, type Database } from '@strukt/db';
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ProviderRegistry } from '@strukt/providers';
import { createFakeCodeHost } from '@strukt/providers/testing';
import { createCore, detectProjects, type Core } from '../src';

let tmp: string;
let repo: string;
let database: Database;
let core: Core;
const ident = {
  GIT_AUTHOR_NAME: 't',
  GIT_AUTHOR_EMAIL: 't@t',
  GIT_COMMITTER_NAME: 't',
  GIT_COMMITTER_EMAIL: 't@t',
};
const put = async (rel: string, content: string) => {
  const f = path.join(repo, rel);
  await mkdir(path.dirname(f), { recursive: true });
  await writeFile(f, content);
};
const pkg = (name: string, scripts: Record<string, string>) => JSON.stringify({ name, scripts });

/** A monorepo shaped like the plan's acceptance example: five apps, a library and the root. */
async function monorepo() {
  await put('pnpm-workspace.yaml', "packages:\n  - 'apps/*'\n  - 'packages/*'\n  - '../outside'\n");
  await put('pnpm-lock.yaml', '');
  await put('package.json', pkg('harbor', { dev: 'turbo dev', test: 'turbo test' }));
  for (const app of ['web', 'api', 'board', 'docs', 'storybook'])
    await put(`apps/${app}/package.json`, pkg(`@harbor/${app}`, { dev: 'vite' }));
  await put('apps/web/public/favicon.ico', 'ico');
  await put('apps/board/app/favicon.png', 'png');
  await put('packages/ui/package.json', pkg('@harbor/ui', { build: 'tsc' }));
  await git(['add', '.'], { cwd: repo });
  await git(['commit', '-q', '-m', 'init'], { cwd: repo, env: ident });
}

beforeEach(async () => {
  tmp = await realpath(await mkdtemp(path.join(os.tmpdir(), 'strukt-prj-')));
  repo = path.join(tmp, 'harbor');
  await mkdir(repo);
  await git(['init', '-q', '-b', 'main', repo], { cwd: tmp });
  database = openDatabase({ file: ':memory:' });
  core = createCore(database);
});
afterEach(async () => {
  await core.shutdown();
  database.close();
  await rm(tmp, { recursive: true, force: true });
});

describe('adding a repo', () => {
  it('offers each app of a monorepo plus the whole repo, with icons', async () => {
    await monorepo();
    const found = await core.projects.inspect({ path: repo });
    expect(found).toMatchObject({ root: repo, name: 'harbor', defaultBranch: 'main', added: [] });
    expect(found.detection.monorepo).toBe(true);
    expect(found.detection.projects.map((p) => p.name)).toEqual([
      'api',
      'board',
      'docs',
      'storybook',
      'web',
      'harbor',
    ]);
    const icons = Object.fromEntries(found.detection.projects.map((p) => [p.name, p.icon]));
    expect(icons.api).toMatchObject({ kind: 'letter', letter: 'A' });
    expect(icons.web).toEqual({ kind: 'file', path: 'apps/web/public/favicon.ico' });
    expect(icons.board).toEqual({ kind: 'file', path: 'apps/board/app/favicon.png' });
  });

  it('adds the projects you keep, with your names and commands, and lists them', async () => {
    await monorepo();
    const added = await core.projects.add({
      repoPath: repo,
      projects: [
        { appPath: 'apps/web', name: 'Website', commands: { run: 'pnpm --filter web dev', setup: '' } },
        { appPath: '.', name: 'harbor' },
      ],
    });
    expect(added.map((p) => p.name)).toEqual(['Website', 'harbor']);
    expect(added[0]!.commands).toEqual({ run: 'pnpm --filter web dev' });
    expect(added[1]!.commands.setup).toBe('pnpm install --frozen-lockfile');
    expect(added[0]!.icon).toEqual({ kind: 'file', path: 'apps/web/public/favicon.ico' });
    const listed = core.projects.list();
    expect(listed).toHaveLength(2);
    expect(listed[0]).toMatchObject({ repoPath: repo, defaultBranch: 'main' });

    const again = await core.projects.inspect({ path: repo });
    expect(again.added.sort()).toEqual(['.', 'apps/web']);
    await expect(
      core.projects.add({ repoPath: repo, projects: [{ appPath: 'apps/web', name: 'web' }] }),
    ).rejects.toThrow(/already a project/);
    // Leaving the list out adds everything not added yet.
    const rest = await core.projects.add({ repoPath: repo });
    expect(rest.map((p) => p.appPath).sort()).toEqual([
      'apps/api',
      'apps/board',
      'apps/docs',
      'apps/storybook',
    ]);
    expect(database.events.list({ types: ['repo.added'] })).toHaveLength(1);
  });

  it('only accepts workspace folders, and lists the ones it left out with why', async () => {
    await monorepo();
    const found = await core.projects.inspect({ path: repo });
    expect(found.detection.leftOut).toEqual([
      expect.objectContaining({
        appPath: 'packages/ui',
        reason: expect.stringMatching(/No dev, start or serve/),
      }),
    ]);
    await expect(
      core.projects.add({ repoPath: repo, projects: [{ appPath: '../outside', name: 'x' }] }),
    ).rejects.toThrow(/not a workspace folder of harbor/);
    expect(core.projects.list()).toEqual([]);
    // Leaving the list out never adds a left-out folder. Naming it adds it anyway.
    expect((await core.projects.add({ repoPath: repo })).map((p) => p.appPath)).not.toContain('packages/ui');
    const [ui] = await core.projects.add({
      repoPath: repo,
      projects: [{ appPath: 'packages/ui', name: 'ui' }],
    });
    expect(ui).toMatchObject({ appPath: 'packages/ui', commands: { setup: '(from harbor)' } });
  });

  it('offers apps whose scripts have a prefix, like api:dev', async () => {
    await put('pnpm-workspace.yaml', "packages:\n  - 'apps/*'\n");
    await put('package.json', pkg('shop', { 'api:dev': 'pnpm --filter api dev' }));
    await put('apps/api/package.json', pkg('@shop/api', { 'api:dev': 'tsx watch src', 'docs:dev': 'x' }));
    await put('apps/docs/package.json', pkg('@shop/docs', { 'docs:start': 'astro dev' }));
    await git(['add', '.'], { cwd: repo });
    await git(['commit', '-q', '-m', 'init'], { cwd: repo, env: ident });
    const found = await core.projects.inspect({ path: repo });
    const run = Object.fromEntries(found.detection.projects.map((p) => [p.appPath, p.commands.run]));
    expect(run).toEqual({
      'apps/api': 'pnpm --filter @shop/api api:dev',
      'apps/docs': 'pnpm --filter @shop/docs docs:start',
      // The root's api:dev is one app's: the whole repo has nothing of its own to run.
      '.': undefined,
    });
    expect(found.detection.leftOut).toEqual([]);
  });

  it('refuses folders that are not a repo top folder, symlinks and relative paths', async () => {
    await monorepo();
    await expect(core.projects.inspect({ path: path.join(repo, 'apps') })).rejects.toThrow(/inside the repo/);
    await mkdir(path.join(tmp, 'plain'));
    await expect(core.projects.inspect({ path: path.join(tmp, 'plain') })).rejects.toThrow(/not a git repo/);
    await symlink(repo, path.join(tmp, 'link'));
    await expect(core.projects.inspect({ path: path.join(tmp, 'link') })).rejects.toThrow(/not a folder/);
    await expect(core.projects.inspect({ path: 'harbor' })).rejects.toThrow();
    await expect(core.projects.inspect({ path: path.join(tmp, 'missing') })).rejects.toThrow(/no folder/);
  });

  it('serves file icons as data URLs and never through a symlink', async () => {
    await monorepo();
    const [web, api] = await core.projects.add({
      repoPath: repo,
      projects: [
        { appPath: 'apps/web', name: 'web' },
        { appPath: 'apps/api', name: 'api' },
      ],
    });
    expect(await core.projects.icon({ projectId: web!.id })).toEqual({
      dataUrl: `data:image/x-icon;base64,${Buffer.from('ico').toString('base64')}`,
    });
    expect(await core.projects.icon({ projectId: api!.id })).toBeNull();
    await rm(path.join(repo, 'apps/web/public'), { recursive: true });
    await mkdir(path.join(tmp, 'elsewhere'));
    await writeFile(path.join(tmp, 'elsewhere/favicon.ico'), 'secret');
    await symlink(path.join(tmp, 'elsewhere'), path.join(repo, 'apps/web/public'));
    expect(await core.projects.icon({ projectId: web!.id })).toBeNull();
  });

  it('records the remote and finds no code host when none is registered', async () => {
    await monorepo();
    await git(['remote', 'add', 'origin', 'git@github.com:someone/harbor.git'], { cwd: repo });
    const found = await core.projects.inspect({ path: repo });
    expect(found).toMatchObject({
      remoteUrl: 'git@github.com:someone/harbor.git',
      codeHostProvider: null,
    });
  });

  it('finds the code host through the registered code host providers', async () => {
    await monorepo();
    await git(['remote', 'add', 'origin', 'git@git.example.com:someone/harbor.git'], { cwd: repo });
    expect((await core.projects.inspect({ path: repo })).codeHostProvider).toBeNull();
    const providers = new ProviderRegistry().register(
      { kind: 'code_host', id: 'example', displayName: 'Example', auth: 'none', tested: true },
      createFakeCodeHost({ id: 'example', host: 'git.example.com' }),
    );
    const withHost = createCore(database, { providers });
    expect((await withHost.projects.inspect({ path: repo })).codeHostProvider).toBe('example');
    await withHost.shutdown();
  });

  it('changes a project name, commands and files to copy', async () => {
    await monorepo();
    const [web] = await core.projects.add({
      repoPath: repo,
      projects: [{ appPath: 'apps/web', name: 'web' }],
    });
    const changed = core.projects.update({
      projectId: web!.id,
      name: 'site',
      commands: { run: 'pnpm dev' },
      filesToCopy: ['.env'],
    });
    expect(changed).toMatchObject({ name: 'site', commands: { run: 'pnpm dev' }, filesToCopy: ['.env'] });
  });
});

describe("the repo's .strukt/project.json", () => {
  /** A repo whose .strukt/ says Shop, with its own run command, on Develop; web keeps its own name. */
  async function configured() {
    await monorepo();
    await put(
      '.strukt/project.json',
      JSON.stringify({
        project: {
          name: 'Shop',
          commands: { run: 'pnpm dev:all' },
          environments: [
            { name: 'Develop', baseBranch: 'develop' },
            { name: 'Main', baseBranch: 'main' },
            { name: 'Broken', baseBranch: 'a..b' },
          ],
        },
      }),
    );
    await put(
      '.strukt/apps/web.json',
      JSON.stringify({ extends: '../project.json', project: { name: 'Storefront' } }),
    );
    await git(['add', '.'], { cwd: repo });
    await git(['commit', '-q', '-m', 'config'], { cwd: repo, env: ident });
    await git(['branch', 'develop'], { cwd: repo });
  }

  const shape = (c: Core) =>
    c.projects
      .list()
      .map((p) => ({
        appPath: p.appPath,
        name: p.name,
        run: p.commands.run,
        envs: c.environments
          .list({ projectId: p.id })
          .map((e) => `${e.name} on ${e.baseBranch}`)
          .sort(),
      }))
      .sort((a, b) => a.appPath.localeCompare(b.appPath));

  it('gives the CLI and the window the same projects and environments', async () => {
    await configured();
    // What the CLI (and Home's tool) sends: only the repo.
    await core.projects.add({
      repoPath: repo,
      projects: [
        { appPath: '.', name: 'Shop' },
        { appPath: 'apps/web', name: 'Storefront' },
      ],
    });
    const fromCli = shape(core);
    expect(fromCli).toEqual([
      { appPath: '.', name: 'Shop', run: 'pnpm dev:all', envs: ['Develop on develop', 'Main on main'] },
      // An app gets the whole repo's environments, and its own name.
      {
        appPath: 'apps/web',
        name: 'Storefront',
        run: 'pnpm --filter @harbor/web dev',
        envs: ['Develop on develop', 'Main on main'],
      },
    ]);

    // What the window sends: the projects it shows from `proposed`, and no environments untouched.
    const other = openDatabase({ file: ':memory:' });
    const window = createCore(other);
    try {
      const found = await window.projects.inspect({ path: repo });
      expect(found.proposed['.']).toMatchObject({
        name: 'Shop',
        environments: [{ name: 'Develop', baseBranch: 'develop' }],
        fromRepo: true,
      });
      await window.projects.add({
        repoPath: repo,
        projects: ['.', 'apps/web'].map((appPath) => ({
          appPath,
          name: found.proposed[appPath]!.name,
          commands: found.proposed[appPath]!.commands,
        })),
      });
      expect(shape(window)).toEqual(fromCli);
    } finally {
      await window.shutdown();
      other.close();
    }
  });

  it('uses the repo for everything you leave out, and your list when you give one', async () => {
    await configured();
    const all = await core.projects.add({ repoPath: repo });
    expect(all.find((p) => p.appPath === '.')).toMatchObject({
      name: 'Shop',
      commands: { run: 'pnpm dev:all' },
    });
    expect(all.find((p) => p.appPath === 'apps/api')?.name).toBe('api');
    await rm(path.join(tmp, 'harbor', '.strukt', 'apps'), { recursive: true });
    const other = openDatabase({ file: ':memory:' });
    const mine = createCore(other);
    try {
      await mine.projects.add({
        repoPath: repo,
        projects: [{ appPath: '.', name: 'Mine' }],
        environments: [],
      });
      expect(shape(mine)).toEqual([
        { appPath: '.', name: 'Mine', run: 'pnpm dev:all', envs: ['Main on main'] },
      ]);
    } finally {
      await mine.shutdown();
      other.close();
    }
  });
});

describe('project icons', () => {
  it('falls back to the repo favicon and badges projects that would look the same', async () => {
    await put('package.json', JSON.stringify({ name: 'r', workspaces: ['apps/*'], scripts: { dev: 'x' } }));
    await put('public/favicon.svg', '<svg/>');
    await put('apps/one/package.json', pkg('one', { dev: 'vite' }));
    await put('apps/two/package.json', pkg('two', { dev: 'vite' }));
    await put('apps/two/src/favicon.svg', '<svg/>');
    const d = await detectProjects(repo);
    const icons = Object.fromEntries(d.projects.map((p) => [p.name, p.icon]));
    expect(icons.one).toEqual({ kind: 'file', path: 'public/favicon.svg', badge: 'O' });
    expect(icons.harbor).toEqual({ kind: 'file', path: 'public/favicon.svg', badge: 'H' });
    expect(icons.two).toEqual({ kind: 'file', path: 'apps/two/src/favicon.svg' });
  });

  it('skips a favicon that is a symlink', async () => {
    await put('package.json', pkg('r', { dev: 'x' }));
    await put('real.svg', '<svg/>');
    await mkdir(path.join(repo, 'public'));
    await symlink(path.join(repo, 'real.svg'), path.join(repo, 'public/favicon.svg'));
    const d = await detectProjects(repo);
    expect(d.projects[0]!.icon.kind).toBe('letter');
  });
});
