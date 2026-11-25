/**
 * Removing a project from Strukt (R3-6): the check of what would stay only on this Mac, and the
 * removal that archives its spaces and forgets it without touching the repo. Real temp git repos
 * with a bare remote.
 */
import { openDatabase, projects, repos, spaces, type Database } from '@strukt/db';
import { git } from '@strukt/git';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createCore, scanUnpushed, type Core } from '../src';

const ENV = {
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'T',
  GIT_AUTHOR_EMAIL: 't@example.invalid',
  GIT_COMMITTER_NAME: 'T',
  GIT_COMMITTER_EMAIL: 't@example.invalid',
};
let base: string;
let repo: string;
let remote: string;
let database: Database;
let core: Core;
const run = (cwd: string, ...args: string[]) => git(args, { cwd, env: ENV });
const commit = async (cwd: string, file: string, text: string) => {
  writeFileSync(join(cwd, file), text);
  await run(cwd, 'add', file);
  await run(cwd, 'commit', '-qm', `change ${file}`);
};

beforeEach(async () => {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'strukt-remove-')));
  repo = join(base, 'repo');
  remote = join(base, 'remote.git');
  mkdirSync(repo);
  await run(base, 'init', '-q', '--bare', '-b', 'main', remote);
  await run(repo, 'init', '-q', '-b', 'main');
  await commit(repo, 'README.md', '# Repo\n');
  await run(repo, 'remote', 'add', 'origin', remote);
  await run(repo, 'push', '-q', '-u', 'origin', 'main');
  database = openDatabase({ file: ':memory:' });
  core = createCore(database, {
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

describe('scanUnpushed', () => {
  it('finds uncommitted changes, branches ahead of their remote or with none, and stashes', async () => {
    const folder = { path: repo, label: 'repo', spaceId: null };
    expect(await scanUnpushed(repo, [folder])).toEqual({
      dirty: [],
      branches: [],
      stashes: 0,
      hasRemote: true,
    });

    // Ahead of its remote branch.
    await commit(repo, 'a.txt', 'a');
    // A branch only here, with its own commit.
    await run(repo, 'switch', '-qc', 'local-only');
    await commit(repo, 'b.txt', 'b');
    // A branch only here with nothing new: nothing to lose, so not listed.
    await run(repo, 'branch', 'empty', 'origin/main');
    // Pushed without an upstream set: compared with origin/<name>.
    await run(repo, 'switch', '-qc', 'pushed', 'origin/main');
    await commit(repo, 'c.txt', 'c');
    await run(repo, 'push', '-q', 'origin', 'pushed');
    // A stash, then an uncommitted change and a new file.
    writeFileSync(join(repo, 'c.txt'), 'stashed');
    await run(repo, 'stash', '-q');
    writeFileSync(join(repo, 'c.txt'), 'changed');
    writeFileSync(join(repo, 'new.txt'), 'new');

    const scan = await scanUnpushed(repo, [folder]);
    expect(scan.dirty).toEqual([{ ...folder, count: 2, files: ['c.txt', 'new.txt'] }]);
    expect(scan.stashes).toBe(1);
    expect(scan.branches).toEqual([
      { name: 'local-only', ahead: 2, remote: null, folder: null },
      { name: 'main', ahead: 1, remote: 'origin/main', folder: null },
    ]);
    // The checkout that has a branch open is named.
    await run(repo, 'stash', 'drop', '-q');
    await run(repo, 'checkout', '-q', '--', 'c.txt');
    rmSync(join(repo, 'new.txt'));
    await run(repo, 'switch', '-q', 'local-only');
    const again = await scanUnpushed(repo, [folder], (b) => b !== 'main');
    expect(again.dirty).toEqual([]);
    expect(again.branches).toEqual([{ name: 'local-only', ahead: 2, remote: null, folder: repo }]);
  });

  it('says when the repo has no remote', async () => {
    const lone = join(base, 'lone');
    mkdirSync(lone);
    await run(lone, 'init', '-q', '-b', 'main');
    await commit(lone, 'x.txt', 'x');
    const scan = await scanUnpushed(lone, [{ path: lone, label: 'lone', spaceId: null }]);
    expect(scan.hasRemote).toBe(false);
    expect(scan.branches).toEqual([{ name: 'main', ahead: 1, remote: null, folder: lone }]);
  });
});

describe('removing a project', () => {
  it('lists what stays only on this Mac, with the space branches Strukt can push', async () => {
    const p = core.projects.create({ repoPath: repo, name: 'shop', remoteUrl: remote });
    const space = await core.spaces.settled(
      (await core.spaces.start({ projectId: p.id, title: 'Pricing', start: 'blank' })).id,
    );
    const tree = space.worktreePath!;
    await commit(tree, 'pricing.txt', 'v1');
    writeFileSync(join(tree, 'draft.txt'), 'wip');
    await run(repo, 'branch', 'side');
    await run(repo, 'switch', '-q', 'side');
    await commit(repo, 'side.txt', 'side');
    await run(repo, 'switch', '-q', 'main');

    const check = await core.projectRemoval.check({ projectId: p.id });
    expect(check).toMatchObject({
      name: 'shop',
      repoPath: repo,
      sharedRepo: false,
      hasRemote: true,
      stashes: 0,
      clean: false,
      spaces: { open: [{ id: space.id, title: 'Pricing', folder: tree }], archived: 0, busy: [] },
    });
    expect(check.dirty).toEqual([
      expect.objectContaining({ kind: 'space', spaceId: space.id, path: tree, files: ['draft.txt'] }),
    ]);
    expect(check.branches).toEqual([
      expect.objectContaining({
        name: space.branch,
        ahead: 1,
        remote: null,
        spaceId: space.id,
        spaceTitle: 'Pricing',
        pushable: true,
        why: null,
      }),
      expect.objectContaining({ name: 'side', ahead: 1, spaceId: null, pushable: false }),
    ]);
  });

  it('archives its spaces, forgets it and leaves the repo, branches and saved work as they are', async () => {
    const p = core.projects.create({ repoPath: repo, name: 'shop', remoteUrl: remote });
    const space = await core.spaces.settled(
      (await core.spaces.start({ projectId: p.id, title: 'Pricing', start: 'blank' })).id,
    );
    const tree = space.worktreePath!;
    await commit(tree, 'pricing.txt', 'v1');
    writeFileSync(join(tree, 'draft.txt'), 'wip');

    await expect(core.projectRemoval.remove({ projectId: p.id } as never)).rejects.toThrow();
    const removed = await core.projectRemoval.remove({ projectId: p.id, confirmed: true });
    expect(removed).toEqual({ projectId: p.id, name: 'shop', repoPath: repo, archived: 1 });

    expect(core.projects.list()).toEqual([]);
    expect(database.db.select().from(projects).all()).toEqual([]);
    expect(database.db.select().from(repos).all()).toEqual([]);
    expect(database.db.select().from(spaces).all()).toEqual([]);
    expect(database.events.list({ types: ['project.removed'] })).toHaveLength(1);
    // The repo and the space's branch stay; its folder went the way archiving removes it, and its
    // uncommitted work is saved in the repo.
    expect(existsSync(join(repo, 'README.md'))).toBe(true);
    expect(existsSync(tree)).toBe(false);
    expect((await run(repo, 'branch', '--list', space.branch)).trim()).toContain(space.branch);
    expect((await run(repo, 'for-each-ref', '--format=%(refname)', 'refs/strukt/checkpoints/')).trim()).toBe(
      `refs/strukt/checkpoints/archive-${space.id}`,
    );
  });

  it('keeps the repo for another project of it, and lists only its own space branches', async () => {
    const web = core.projects.create({ repoPath: repo, name: 'web', appPath: 'apps/web', remoteUrl: remote });
    const api = core.projects.create({ repoPath: repo, name: 'api', appPath: 'apps/api', remoteUrl: remote });
    const theirs = await core.spaces.settled(
      (await core.spaces.start({ projectId: api.id, title: 'Auth', start: 'blank' })).id,
    );
    await commit(theirs.worktreePath!, 'auth.txt', 'x');
    await commit(repo, 'main.txt', 'x');

    const check = await core.projectRemoval.check({ projectId: web.id });
    expect(check.sharedRepo).toBe(true);
    expect(check.branches).toEqual([]);

    await core.projectRemoval.remove({ projectId: web.id, confirmed: true });
    expect(core.projects.list().map((x) => x.name)).toEqual(['api']);
    expect(database.db.select().from(repos).all()).toHaveLength(1);
    expect(core.spaces.get(theirs.id).status).toBe('ready');
  });

  it("closes the cards about it, like a removed workflow's, and leaves other projects' cards", async () => {
    const web = core.projects.create({ repoPath: repo, name: 'web', appPath: 'apps/web', remoteUrl: remote });
    const api = core.projects.create({ repoPath: repo, name: 'api', appPath: 'apps/api', remoteUrl: remote });
    const removedCard = (projectId: string) =>
      core.inbox.add({
        kind: 'confirm',
        spaceId: null,
        title: 'Ship was removed from the repo',
        options: [{ label: 'Make a new workflow from it' }, { label: 'Dismiss' }],
        subject: { kind: 'workflow_removed', projectId, workflowId: 'wf_ship', name: 'Ship', yaml: '' },
      });
    const ours = removedCard(web.id);
    const theirs = removedCard(api.id);
    const space = await core.spaces.settled(
      (await core.spaces.start({ projectId: web.id, title: 'Pricing', start: 'blank' })).id,
    );
    const asked = core.inbox.add({ kind: 'question', spaceId: space.id, title: 'Which plan?' });

    await core.projectRemoval.remove({ projectId: web.id, confirmed: true });

    expect(core.inbox.get(ours.id).state).toBe('dismissed');
    expect(core.inbox.get(theirs.id).state).toBe('open');
    expect(core.inbox.list({}).map((c) => c.id)).toEqual([theirs.id]);
    // Its space's card went with the space.
    expect(() => core.inbox.get(asked.id)).toThrow();
    expect(core.workflows.removedFromRepo({ projectId: web.id })).toEqual([]);
  });

  it('waits for a space that is still setting up', async () => {
    const p = core.projects.create({ repoPath: repo, name: 'shop', remoteUrl: remote });
    const started = await core.spaces.start({ projectId: p.id, title: 'Slow', start: 'blank' });
    await expect(core.projectRemoval.remove({ projectId: p.id, confirmed: true })).rejects.toThrow(
      /Slow is still working/,
    );
    await core.spaces.settled(started.id);
  });
});
