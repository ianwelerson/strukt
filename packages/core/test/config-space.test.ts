/**
 * The config space (ADR 0044): one open space per repo, of the internal kind `config`, collects
 * the repo's `.strukt/` changes. Add to it or start it, recognize an older one, and mirror edits
 * made in it back to the main checkout while it is open. Real temp git repos.
 */
import { openDatabase, type Database } from '@strukt/db';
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
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createCore, type Core } from '../src';

const ENV = { GIT_CONFIG_NOSYSTEM: '1' };
let base: string;
let repo: string;
let database: Database;
let core: Core;
const run = (cwd: string, ...args: string[]) => git(args, { cwd, env: ENV });
const inMain = (rel: string) => join(repo, '.strukt', rel);
const readMain = (rel: string) => (existsSync(inMain(rel)) ? readFileSync(inMain(rel), 'utf8') : null);
const writeMain = (rel: string, text: string) => {
  mkdirSync(join(inMain(rel), '..'), { recursive: true });
  writeFileSync(inMain(rel), text);
};

beforeEach(async () => {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'strukt-cfgspace-')));
  repo = join(base, 'repo');
  mkdirSync(join(repo, '.strukt'), { recursive: true });
  await run(repo, 'init', '-q', '-b', 'main');
  await run(repo, 'config', 'user.name', 'T');
  await run(repo, 'config', 'user.email', 't@example.invalid');
  writeFileSync(join(repo, 'README.md'), '# Repo\n');
  writeFileSync(inMain('rules.md'), '# Rules\n');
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
  rmSync(base, { recursive: true, force: true });
});

const events = (type: string) => database.events.list({ types: [type] });

describe('the config space', () => {
  it('starts with the changes, then takes new ones, deletions included', async () => {
    const p = core.projects.create({ repoPath: repo, name: 'shop' });
    writeMain('workflows/ship.yaml', 'name: Ship\nphases: []\n');
    let st = await core.configSpaces.status({ projectId: p.id });
    expect(st).toMatchObject({ available: true, space: null, toAdd: ['workflows/ship.yaml'] });

    const started = await core.configSpaces.add({ projectId: p.id, confirmed: true });
    expect(started).toMatchObject({ started: true, branch: 'strukt/config', files: ['workflows/ship.yaml'] });
    const space = await core.spaces.settled(started.spaceId);
    expect(space).toMatchObject({ kind: 'config', title: 'Project config' });
    const tree = space.worktreePath!;
    expect(readFileSync(join(tree, '.strukt', 'workflows', 'ship.yaml'), 'utf8')).toContain('Ship');
    expect(readFileSync(join(tree, '.strukt', 'local', 'brief.md'), 'utf8')).toContain('Project config');
    // Nothing is committed for you.
    expect((await run(tree, 'log', '-1', '--format=%s')).trim()).toBe('init');

    st = await core.configSpaces.status({ projectId: p.id });
    expect(st.space).toMatchObject({ id: space.id, branch: 'strukt/config', ready: true });
    expect(st.toAdd).toEqual([]);
    expect(st.waiting).toEqual([{ path: 'workflows/ship.yaml', state: 'uncommitted' }]);

    // One more change and a deletion go to the same space.
    writeMain('mcp.json', '{ "version": 1, "servers": {} }\n');
    rmSync(inMain('rules.md'));
    st = await core.configSpaces.status({ projectId: p.id });
    expect(st.toAdd.sort()).toEqual(['mcp.json', 'rules.md']);
    await expect(
      core.configSpaces.add({ projectId: p.id, paths: ['project.json'], confirmed: true }),
    ).rejects.toThrow(/no change to add/);
    const added = await core.configSpaces.add({ projectId: p.id, confirmed: true });
    expect(added).toMatchObject({ started: false, spaceId: space.id });
    expect(existsSync(join(tree, '.strukt', 'rules.md'))).toBe(false);
    expect(readFileSync(join(tree, '.strukt', 'mcp.json'), 'utf8')).toContain('servers');
    await expect(core.configSpaces.add({ projectId: p.id, confirmed: true })).rejects.toThrow(
      /Nothing to add/,
    );

    // Committed in the space: it says so.
    await run(tree, 'add', '.strukt');
    await run(tree, 'commit', '-qm', 'config');
    st = await core.configSpaces.status({ projectId: p.id });
    expect(st.waiting.map((f) => `${f.path} ${f.state}`).sort()).toEqual([
      'mcp.json committed',
      'rules.md committed',
      'workflows/ship.yaml committed',
    ]);
    expect(events('config_space.added')).toHaveLength(1);
  });

  it('adds an image byte for byte (a logo in .strukt/icons/)', async () => {
    const p = core.projects.create({ repoPath: repo, name: 'shop' });
    writeMain('mcp.json', '{ "version": 1, "servers": {} }\n');
    const started = await core.configSpaces.add({ projectId: p.id, confirmed: true });
    const tree = (await core.spaces.settled(started.spaceId)).worktreePath!;
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0xff, 0xfe, 0x00, 0x80]);
    mkdirSync(inMain('icons'), { recursive: true });
    writeFileSync(inMain('icons/project.png'), png);
    let st = await core.configSpaces.status({ projectId: p.id });
    expect(st.toAdd).toEqual(['icons/project.png']);
    await core.configSpaces.add({ projectId: p.id, paths: ['icons/project.png'], confirmed: true });
    expect(readFileSync(join(tree, '.strukt', 'icons', 'project.png')).equals(png)).toBe(true);
    st = await core.configSpaces.status({ projectId: p.id });
    expect(st.toAdd).toEqual([]);
    expect(st.waiting).toContainEqual({ path: 'icons/project.png', state: 'uncommitted' });
  });

  it('is where Saved in the repo opens the config for you to commit', async () => {
    const [p] = await core.projects.add({
      repoPath: repo,
      projects: [{ appPath: '.', name: 'Shop', commands: { run: 'pnpm dev' } }],
      saveInRepo: true,
    });
    const opened = await core.repoConfig.openForCommit({ projectId: p!.id });
    const space = await core.spaces.settled(opened.spaceId);
    expect(space.kind).toBe('config');
    expect(opened.files).toContain('project.json');
  });

  it('mirrors edits made in it to the main checkout, unless the main checkout changed the file too', async () => {
    const p = core.projects.create({ repoPath: repo, name: 'shop' });
    writeMain('mcp.json', '{ "version": 1, "servers": {} }\n');
    const started = await core.configSpaces.add({ projectId: p.id, confirmed: true });
    const tree = (await core.spaces.settled(started.spaceId)).worktreePath!;
    await core.configSpaces.sync();

    // Its agent edits a file and adds one: both show on this Mac.
    writeFileSync(join(tree, '.strukt', 'rules.md'), '# Rules\n\nBe brief.\n');
    writeFileSync(
      join(tree, '.strukt', 'mcp.json'),
      '{ "version": 1, "servers": { "docs": { "url": "https://x.test" } } }\n',
    );
    let changes = await core.configSpaces.sync();
    expect(changes).toEqual([
      expect.objectContaining({
        spaceId: started.spaceId,
        mirrored: ['mcp.json', 'rules.md'],
        conflicts: [],
      }),
    ]);
    expect(readMain('rules.md')).toContain('Be brief.');
    expect(readMain('mcp.json')).toContain('docs');
    expect(events('repo_config.changed').at(-1)?.data).toMatchObject({ projectIds: [p.id] });

    // Changed differently in the main checkout: left alone and named.
    writeMain('rules.md', '# Rules\n\nMine.\n');
    writeFileSync(join(tree, '.strukt', 'rules.md'), '# Rules\n\nTheirs.\n');
    changes = await core.configSpaces.sync();
    expect(changes[0]).toMatchObject({ mirrored: [], conflicts: ['rules.md'] });
    expect(readMain('rules.md')).toContain('Mine.');
    expect((await core.configSpaces.status({ projectId: p.id })).conflicts).toEqual(['rules.md']);

    // Adding the main checkout's version settles it.
    await core.configSpaces.add({ projectId: p.id, paths: ['rules.md'], confirmed: true });
    expect((await core.configSpaces.status({ projectId: p.id })).conflicts).toEqual([]);
    expect(await core.configSpaces.sync()).toEqual([]);

    // A deletion there deletes here too.
    rmSync(join(tree, '.strukt', 'mcp.json'));
    await core.configSpaces.sync();
    expect(readMain('mcp.json')).toBeNull();
  });

  it('watches the space while it is open', async () => {
    const p = core.projects.create({ repoPath: repo, name: 'shop' });
    writeMain('mcp.json', '{ "version": 1, "servers": {} }\n');
    const started = await core.configSpaces.add({ projectId: p.id, confirmed: true });
    const tree = (await core.spaces.settled(started.spaceId)).worktreePath!;
    const heard: string[][] = [];
    core.configSpaces.onChange((c) => heard.push(c.paths));
    await core.configSpaces.tick();
    writeFileSync(join(tree, '.strukt', 'rules.md'), '# Rules\n\nWatched.\n');
    // The file watcher can lag when the machine is busy (the whole workspace's tests at once).
    await vi.waitFor(() => expect(readMain('rules.md')).toContain('Watched.'), { timeout: 20_000 });
    expect(heard).toContainEqual(['rules.md']);

    // Archived: no longer the config space, and no longer watched.
    await core.spaces.archive({ spaceId: started.spaceId });
    await core.configSpaces.tick();
    expect((await core.configSpaces.status({ projectId: p.id })).space).toBeNull();
  }, 30_000);

  it("keeps a dashboard's own change out of the main checkout", async () => {
    const p = core.projects.create({ repoPath: repo, name: 'shop' });
    writeMain('rules.md', '# Rules\n\nNew.\n');
    const started = await core.configSpaces.add({ projectId: p.id, confirmed: true });
    const space = await core.spaces.settled(started.spaceId);
    await core.configSpaces.sync();
    database.db
      .insert((await import('@strukt/db')).dashboardSpaceChanges)
      .values({ projectId: p.id, dashboardId: 'prod', spaceId: space.id, updatedAt: Date.now() })
      .run();
    mkdirSync(join(space.worktreePath!, '.strukt', 'dashboards'), { recursive: true });
    writeFileSync(join(space.worktreePath!, '.strukt', 'dashboards', 'prod.json'), '{}\n');
    const [change] = await core.configSpaces.sync();
    expect(change).toMatchObject({ paths: ['dashboards/prod.json'], mirrored: [] });
    expect(readMain('dashboards/prod.json')).toBeNull();
  });
});

describe('recognizing a config space', () => {
  it("takes Strukt's older strukt/config space as it is", async () => {
    const p = core.projects.create({ repoPath: repo, name: 'shop' });
    const older = await core.spaces.settled(
      (
        await core.spaces.start({
          projectId: p.id,
          title: 'Commit the project config',
          branch: 'strukt/config',
          start: 'blank',
        })
      ).id,
    );
    expect(older.kind).toBe('default');
    const st = await core.configSpaces.status({ projectId: p.id });
    expect(st.space?.id).toBe(older.id);
    expect(core.spaces.get(older.id).kind).toBe('config');
    expect(events('config_space.recognized')[0]?.data).toMatchObject({ how: 'branch' });
  });

  it('offers a space with only .strukt/ changes, and makes it the config space once you confirm', async () => {
    const p = core.projects.create({ repoPath: repo, name: 'shop' });
    const mine = await core.spaces.settled(
      (await core.spaces.start({ projectId: p.id, title: 'Config tweaks', start: 'blank' })).id,
    );
    const other = await core.spaces.settled(
      (await core.spaces.start({ projectId: p.id, title: 'Checkout', start: 'blank' })).id,
    );
    writeFileSync(join(mine.worktreePath!, '.strukt', 'rules.md'), '# Rules\n\nShared.\n');
    await run(mine.worktreePath!, 'commit', '-qam', 'project config');
    writeFileSync(join(other.worktreePath!, 'app.ts'), 'x\n');
    writeFileSync(join(other.worktreePath!, '.strukt', 'rules.md'), '# Rules\n\nToo.\n');

    let st = await core.configSpaces.status({ projectId: p.id });
    expect(st.space).toBeNull();
    expect(st.candidates).toEqual([
      { id: mine.id, title: 'Config tweaks', branch: mine.branch, files: ['rules.md'] },
    ]);
    core.configSpaces.useAsConfigSpace({ projectId: p.id, spaceId: mine.id, confirmed: true });
    st = await core.configSpaces.status({ projectId: p.id });
    expect(st.space?.id).toBe(mine.id);
    expect(st.waiting).toEqual([{ path: 'rules.md', state: 'committed' }]);
    expect(() =>
      core.configSpaces.useAsConfigSpace({ projectId: p.id, spaceId: other.id, confirmed: true }),
    ).toThrow(/already the config space/);
  });
});
