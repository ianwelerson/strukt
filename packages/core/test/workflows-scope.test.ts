/**
 * Workflow ids are scoped by project: a repo's `.strukt/workflows/<id>.yaml` only ever sets that
 * project's own workflow, never another project's or an app-wide one with the same id.
 */
import { openDatabase, workflows as workflowsTable, type Database } from '@strukt/db';
import { git } from '@strukt/git';
import { StruktError } from '@strukt/shared';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createCore, type Core } from '../src';

const ENV = { GIT_CONFIG_NOSYSTEM: '1' };
let base: string;
let database: Database;
let core: Core;

async function repo(name: string): Promise<string> {
  const dir = join(base, name);
  mkdirSync(dir, { recursive: true });
  await git(['init', '-q', '-b', 'main'], { cwd: dir, env: ENV });
  await git(['config', 'user.name', 'T'], { cwd: dir, env: ENV });
  await git(['config', 'user.email', 't@example.invalid'], { cwd: dir, env: ENV });
  writeFileSync(join(dir, 'README.md'), '# Repo\n');
  await git(['add', '.'], { cwd: dir, env: ENV });
  await git(['commit', '-qm', 'init'], { cwd: dir, env: ENV });
  return dir;
}

const workflowFile = (dir: string, id: string, yaml: string) => {
  mkdirSync(join(dir, '.strukt', 'workflows'), { recursive: true });
  writeFileSync(join(dir, '.strukt', 'workflows', `${id}.yaml`), yaml);
};

const errorOf = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    if (e instanceof StruktError) return e;
    throw e;
  }
  throw new Error('expected an error');
};

const SHIP = 'name: Ship it\nphases:\n  - name: Implement\n  - name: Review\n';
const SLOW = 'name: Slow release\nphases:\n  - name: Plan\n  - name: Implement\n';

beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'strukt-wf-scope-')));
  database = openDatabase({ file: ':memory:' });
  core = createCore(database, { projectConfigInRepo: true });
});

afterEach(() => {
  database.close();
  rmSync(base, { recursive: true, force: true });
});

describe('workflows scoped by project', () => {
  it("keeps one repo's workflow file from replacing another project's with the same id", async () => {
    const shop = core.projects.create({ repoPath: await repo('shop'), name: 'shop' });
    const blog = core.projects.create({ repoPath: await repo('blog'), name: 'blog' });
    workflowFile(join(base, 'shop'), 'release', SHIP);
    workflowFile(join(base, 'blog'), 'release', SLOW);

    const shopList = core.workflows.list({ projectId: shop.id });
    const blogList = core.workflows.list({ projectId: blog.id });
    expect(shopList.find((w) => w.id === 'release')).toMatchObject({ name: 'Ship it', projectId: shop.id });
    expect(blogList.find((w) => w.id === 'release')).toMatchObject({
      name: 'Slow release',
      projectId: blog.id,
    });
    // Reading the blog's file again didn't touch the shop's.
    expect(core.workflows.list({ projectId: shop.id }).find((w) => w.id === 'release')?.name).toBe('Ship it');

    // Each project's spaces follow their own.
    for (const [p, name] of [
      [shop, 'Ship it'],
      [blog, 'Slow release'],
    ] as const) {
      const space = core.spaces.create({
        projectId: p.id,
        title: 'Work',
        branch: `work-${p.name}`,
        base: 'main',
      });
      await core.workflows.setForSpace({ spaceId: space.id, workflowId: 'release' });
      expect(core.workflows.resolve(core.spaces.get(space.id)).name).toBe(name);
    }

    // Without a project the id is ambiguous; with one it's exact.
    expect(errorOf(() => core.workflows.get({ workflowId: 'release' })).code).toBe('CONFLICT');
    expect(core.workflows.get({ workflowId: 'release', projectId: blog.id }).name).toBe('Slow release');

    // Removing the blog's leaves the shop's and its spaces alone.
    core.workflows.remove({ workflowId: 'release', projectId: blog.id });
    expect(core.workflows.get({ workflowId: 'release' }).name).toBe('Ship it');
    const shopSpace = core.spaces.list({ projectId: shop.id })[0]!;
    expect(shopSpace.workflowId).toBe('release');
  });

  it('never lets a repo file replace an app-wide workflow or a built-in one', async () => {
    const shop = core.projects.create({ repoPath: await repo('shop'), name: 'shop' });
    const blog = core.projects.create({ repoPath: await repo('blog'), name: 'blog' });
    const team = core.workflows.save({ yaml: 'name: Team\nphases:\n  - name: Implement\n' });
    workflowFile(join(base, 'shop'), team.id, SLOW);
    workflowFile(join(base, 'shop'), 'ship-draft-pr', SLOW);

    // The shop sees its own file under that id; the blog and the app keep the app-wide one.
    expect(core.workflows.list({ projectId: shop.id }).filter((w) => w.id === team.id)).toMatchObject([
      { name: 'Slow release', projectId: shop.id },
    ]);
    expect(core.workflows.get({ workflowId: team.id }).name).toBe('Team');
    expect(core.workflows.list({ projectId: blog.id }).find((w) => w.id === team.id)?.name).toBe('Team');
    const blogSpace = core.spaces.create({ projectId: blog.id, title: 'Work', branch: 'w', base: 'main' });
    await core.workflows.setForSpace({ spaceId: blogSpace.id, workflowId: team.id });
    expect(core.workflows.resolve(core.spaces.get(blogSpace.id)).name).toBe('Team');

    // A file named like a built-in workflow is ignored.
    const builtIn = core.workflows.list({ projectId: shop.id }).filter((w) => w.id === 'ship-draft-pr');
    expect(builtIn).toMatchObject([{ name: 'Ship as draft PR', builtIn: true }]);
    expect(
      database.db
        .select()
        .from(workflowsTable)
        .all()
        .filter((r) => r.id === 'ship-draft-pr'),
    ).toEqual([]);
  });

  it('only lets a space pick a workflow its own project can see', async () => {
    const shop = core.projects.create({ repoPath: await repo('shop'), name: 'shop' });
    const blog = core.projects.create({ repoPath: await repo('blog'), name: 'blog' });
    const blogOnly = core.workflows.save({ projectId: blog.id, yaml: SLOW });
    const space = core.spaces.create({ projectId: shop.id, title: 'Work', branch: 'w', base: 'main' });
    await expect(core.workflows.setForSpace({ spaceId: space.id, workflowId: blogOnly.id })).rejects.toThrow(
      /for this project/,
    );
    // A space that names another project's id (from older data) doesn't follow it.
    core.settings.set({
      key: 'workflow.default',
      value: blogOnly.id,
      scope: { scope: 'project', id: shop.id },
    });
    expect(core.workflows.resolve(core.spaces.get(space.id)).id).toBe('free-form');
  });

  it('keeps an id unique within a project and among the app-wide ones', async () => {
    const shop = core.projects.create({ repoPath: await repo('shop'), name: 'shop' });
    const row = { id: 'same', name: 'Same', yaml: SHIP };
    database.db
      .insert(workflowsTable)
      .values({ ...row, projectId: shop.id })
      .run();
    expect(() =>
      database.db
        .insert(workflowsTable)
        .values({ ...row, projectId: shop.id })
        .run(),
    ).toThrow(/UNIQUE/);
    database.db
      .insert(workflowsTable)
      .values({ ...row, projectId: null })
      .run();
    expect(() =>
      database.db
        .insert(workflowsTable)
        .values({ ...row, projectId: null })
        .run(),
    ).toThrow(/UNIQUE/);
  });

  it('skips a workflow file too big to save here', async () => {
    const shop = core.projects.create({ repoPath: await repo('shop'), name: 'shop' });
    workflowFile(join(base, 'shop'), 'huge', `${SHIP}# ${'x'.repeat(60_000)}\n`);
    expect(core.workflows.list({ projectId: shop.id }).some((w) => w.id === 'huge')).toBe(false);
  });

  it('never removes a file through a linked workflows folder', async () => {
    const shop = core.projects.create({ repoPath: await repo('shop'), name: 'shop' });
    const w = core.workflows.save({ projectId: shop.id, yaml: SHIP });
    // A pull turns the repo's workflows folder into a link to somewhere else on the Mac.
    const elsewhere = join(base, 'elsewhere');
    mkdirSync(elsewhere);
    writeFileSync(join(elsewhere, `${w.id}.yaml`), 'not yours\n');
    rmSync(join(base, 'shop', '.strukt', 'workflows'), { recursive: true, force: true });
    symlinkSync(elsewhere, join(base, 'shop', '.strukt', 'workflows'));
    core.workflows.remove({ workflowId: w.id, projectId: shop.id });
    expect(existsSync(join(elsewhere, `${w.id}.yaml`))).toBe(true);
  });
});
