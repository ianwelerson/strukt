import { git } from '@strukt/git';
import { inboxItems, openDatabase, type Database } from '@strukt/db';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createCore, type Core } from '../src';

let tmp: string;
let repo: string;
let database: Database;
let core: Core;
let projectId: string;
const ident = {
  GIT_AUTHOR_NAME: 't',
  GIT_AUTHOR_EMAIL: 't@t',
  GIT_COMMITTER_NAME: 't',
  GIT_COMMITTER_EMAIL: 't@t',
};
const run = (...args: string[]) => git(args, { cwd: repo, env: ident });

beforeEach(async () => {
  tmp = await realpath(await mkdtemp(path.join(os.tmpdir(), 'strukt-env-')));
  repo = path.join(tmp, 'site');
  await git(['init', '-q', '-b', 'main', repo], { cwd: tmp });
  await writeFile(
    path.join(repo, 'package.json'),
    JSON.stringify({ name: 'site', scripts: { dev: 'vite' } }),
  );
  await run('add', '.');
  await run('commit', '-q', '-m', 'init');
  database = openDatabase({ file: ':memory:' });
  core = createCore(database);
  projectId = (await core.projects.add({ repoPath: repo }))[0]!.id;
});
afterEach(async () => {
  await core.shutdown();
  database.close();
  await rm(tmp, { recursive: true, force: true });
});

describe('environments', () => {
  it('gives every new project a Main environment used for new work', () => {
    const [main, ...rest] = core.environments.list({ projectId });
    expect(rest).toEqual([]);
    expect(main).toMatchObject({ name: 'Main', baseBranch: 'main', useForNew: true, longLived: false });
    expect(core.environments.resolve(projectId)?.id).toBe(main!.id);
  });

  it('adds environments with their own overrides, one used for new work at a time', async () => {
    await run('branch', 'staging');
    const staging = await core.environments.add({
      projectId,
      name: 'Staging',
      baseBranch: 'staging',
      url: 'https://staging.example.com',
      queryParams: { preview: '1' },
      previewUrlTemplate: 'https://pr-{number}.example.com',
      notes: 'Uses the staging database.',
      matchWords: ['staging'],
      longLived: true,
      useForNew: true,
    });
    expect(staging).toMatchObject({ url: 'https://staging.example.com', queryParams: { preview: '1' } });
    const envs = core.environments.list({ projectId });
    expect(envs.map((e) => [e.name, e.useForNew])).toEqual([
      ['Main', false],
      ['Staging', true],
    ]);
    expect(core.environments.resolve(projectId)?.name).toBe('Staging');
    expect(core.environments.resolve(projectId, envs[0]!.id)?.name).toBe('Main');

    await expect(core.environments.add({ projectId, name: 'staging', baseBranch: 'main' })).rejects.toThrow(
      /already has an environment called Staging/,
    );
    await expect(core.environments.add({ projectId, name: 'Bad', baseBranch: 'no..dots' })).rejects.toThrow(
      /not a valid branch name/,
    );
    await expect(core.environments.update({ environmentId: staging.id, useForNew: false })).rejects.toThrow(
      /Pick another environment/,
    );
    const main = await core.environments.update({ environmentId: envs[0]!.id, useForNew: true, notes: 'n' });
    expect(main).toMatchObject({ useForNew: true, notes: 'n' });
    expect(core.environments.get(staging.id).useForNew).toBe(false);
  });

  it('removes an environment but never the last one, and hands new work to another', async () => {
    const [main] = core.environments.list({ projectId });
    expect(() => core.environments.remove({ environmentId: main!.id })).toThrow(/at least one environment/);
    const qa = await core.environments.add({ projectId, name: 'QA', baseBranch: 'main' });
    core.environments.remove({ environmentId: main!.id });
    expect(core.environments.get(qa.id).useForNew).toBe(true);
  });

  it('adds long-lived branches you pick when the project is added', async () => {
    await run('branch', 'staging');
    const other = path.join(tmp, 'other');
    await git(['init', '-q', '-b', 'main', other], { cwd: tmp });
    await git(['commit', '-q', '--allow-empty', '-m', 'init'], { cwd: other, env: ident });
    await git(['branch', 'staging'], { cwd: other });
    const found = await core.projects.inspect({ path: other });
    expect(found.longLivedBranches).toEqual([{ branch: 'staging', remote: false }]);
    const [added] = await core.projects.add({
      repoPath: other,
      environments: [{ name: 'Staging', baseBranch: 'staging' }],
    });
    expect(core.environments.list({ projectId: added!.id }).map((e) => [e.name, e.longLived])).toEqual([
      ['Main', false],
      ['Staging', true],
    ]);
    await expect(
      core.projects.add({ repoPath: repo, environments: [{ name: 'Main', baseBranch: 'x' }] }),
    ).rejects.toThrow(/can't be an environment/);
  });

  it('suggests long-lived branches that are not environments yet', async () => {
    for (const b of ['staging', 'release/2026-11', 'feature-x', 'develop']) await run('branch', b);
    await core.environments.add({ projectId, name: 'Develop', baseBranch: 'develop' });
    const suggested = await core.environments.suggest({ projectId });
    expect(suggested.map((s) => s.branch)).toEqual(['release/2026-11', 'staging']);
  });

  it('asks once when a long-lived branch is merged or deleted, then removes or keeps it', async () => {
    await run('checkout', '-q', '-b', 'staging');
    await writeFile(path.join(repo, 'staging.txt'), 'x');
    await run('add', '.');
    await run('commit', '-q', '-m', 'staging work');
    await run('checkout', '-q', 'main');
    await run('branch', 'release/1');
    const staging = await core.environments.add({
      projectId,
      name: 'Staging',
      baseBranch: 'staging',
      longLived: true,
    });
    const release = await core.environments.add({
      projectId,
      name: 'Release',
      baseBranch: 'release/1',
      longLived: true,
    });
    expect(await core.environments.checkBranches()).toEqual([]);

    await run('merge', '-q', '--no-ff', '-m', 'merge staging', 'staging');
    await run('branch', '-D', 'release/1');
    const gone = await core.environments.checkBranches();
    expect(gone.map((g) => [g.environment.name, g.reason]).sort()).toEqual([
      ['Release', 'deleted'],
      ['Staging', 'merged'],
    ]);
    // Asked once: a second check finds nothing new.
    expect(await core.environments.checkBranches()).toEqual([]);
    expect(
      core.environments
        .gone()
        .map((e) => e.name)
        .sort(),
    ).toEqual(['Release', 'Staging']);
    const asks = database.db.select().from(inboxItems).all();
    expect(asks.map((a) => a.title).sort()).toEqual([
      'release/1 was deleted. Remove the Release environment or keep it?',
      'staging was merged. Remove the Staging environment or keep it?',
    ]);

    core.environments.keep({ environmentId: staging.id });
    core.environments.remove({ environmentId: release.id });
    expect(core.environments.gone()).toEqual([]);
    expect(await core.environments.checkBranches()).toEqual([]);
    expect(
      database.db
        .select()
        .from(inboxItems)
        .all()
        .map((a) => [a.state, a.payload.answer])
        .sort(),
    ).toEqual([
      ['answered', 'kept'],
      ['answered', 'removed'],
    ]);
  });

  it('asks once for a branch every project of a repo uses, and the card removes them all', async () => {
    await run('checkout', '-q', '-b', 'staging');
    await writeFile(path.join(repo, 'staging.txt'), 'x');
    await run('add', '.');
    await run('commit', '-q', '-m', 'staging work');
    await run('checkout', '-q', 'main');
    const other = core.projects.create({ repoPath: repo, name: 'admin', appPath: 'apps/admin' });
    const a = await core.environments.add({
      projectId,
      name: 'Staging',
      baseBranch: 'staging',
      longLived: true,
    });
    const b = await core.environments.add({
      projectId: other.id,
      name: 'Staging',
      baseBranch: 'staging',
      longLived: true,
    });
    await run('merge', '-q', '--no-ff', '-m', 'merge staging', 'staging');
    expect((await core.environments.checkBranches()).map((g) => g.environment.id).sort()).toEqual(
      [a.id, b.id].sort(),
    );
    const cards = core.inbox.list();
    expect(cards.map((c) => c.title)).toEqual([
      'staging was merged. Remove the Staging environment from 2 projects or keep it?',
    ]);
    expect(cards[0]!.options.map((o) => o.label)).toEqual(['Remove', 'Keep']);
    core.inbox.answer({ cardId: cards[0]!.id, choice: 0 });
    expect(core.environments.list({ projectId }).map((e) => e.name)).toEqual(['Main']);
    expect(core.environments.list({ projectId: other.id }).map((e) => e.name)).toEqual(['Main']);
    expect(core.inbox.list()).toEqual([]);
  });
});
