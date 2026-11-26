import { git } from '@strukt/git';
import { clonefile } from '@strukt/native-darwin';
import { eq, openDatabase, spaces, type Database } from '@strukt/db';
import net from 'node:net';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createCore, createQueueStarter, EXPLAIN_AND_STOP, type Core, type SpaceLifecycle } from '../src';

let tmp: string;
let repo: string;
let database: Database;
let core: Core;
let projectId: string;
let runCommand: ReturnType<typeof vi.fn<(command: string, cwd: string) => Promise<void>>>;
let firstPrompt: ReturnType<typeof vi.fn<(spaceId: string, text: string) => Promise<unknown>>>;
const ident = {
  GIT_AUTHOR_NAME: 't',
  GIT_AUTHOR_EMAIL: 't@t',
  GIT_COMMITTER_NAME: 't',
  GIT_COMMITTER_EMAIL: 't@t',
};
const run = (...args: string[]) => git(args, { cwd: repo, env: ident });

beforeEach(async () => {
  tmp = await realpath(await mkdtemp(path.join(os.tmpdir(), 'strukt-life-')));
  repo = path.join(tmp, 'site');
  await git(['init', '-q', '-b', 'main', repo], { cwd: tmp });
  await writeFile(
    path.join(repo, 'package.json'),
    JSON.stringify({ name: 'site', scripts: { dev: 'vite' } }),
  );
  await writeFile(path.join(repo, 'pnpm-lock.yaml'), 'lockfileVersion: 9\n');
  await writeFile(path.join(repo, '.gitignore'), 'node_modules\n.env\n');
  await run('add', '.');
  await run('commit', '-q', '-m', 'init');
  await mkdir(path.join(repo, 'node_modules/pkg'), { recursive: true });
  await writeFile(path.join(repo, 'node_modules/pkg/index.js'), 'module.exports = 1');
  await writeFile(path.join(repo, '.env'), 'PORT=3000\n');
  database = openDatabase({ file: ':memory:' });
  runCommand = vi.fn<(command: string, cwd: string) => Promise<void>>().mockResolvedValue(undefined);
  firstPrompt = vi.fn<(spaceId: string, text: string) => Promise<unknown>>().mockResolvedValue(undefined);
  core = createCore(database, {
    spaces: { root: path.join(tmp, 'spaces'), clone: clonefile, runCommand, firstPrompt },
  });
  const [project] = await core.projects.add({ repoPath: repo });
  projectId = project!.id;
  core.projects.update({ projectId, filesToCopy: ['.env'] });
});
afterEach(async () => {
  await core.shutdown();
  database.close();
  await rm(tmp, { recursive: true, force: true });
});

const statuses = (id: string) =>
  database.events
    .list({ types: ['space.status_changed'] })
    .filter((e) => e.subjectId === id)
    .map((e) => e.data.to);

describe.runIf(process.platform === 'darwin')('starting a space', () => {
  it('opens at once while setting up, then is ready with its folder, files and ports', async () => {
    const space = await core.spaces.start({ projectId, title: 'Pricing toggle', start: 'blank' });
    expect(space).toMatchObject({
      status: 'setting_up',
      branch: 'pricing-toggle',
      base: 'main',
      worktreePath: null,
    });
    expect(space.portStart).toBe(40000);
    const ready = await core.spaces.settled(space.id);
    expect(ready.status).toBe('ready');
    expect(ready.worktreePath!.startsWith(path.join(tmp, 'spaces'))).toBe(true);
    expect(existsSync(path.join(ready.worktreePath!, 'node_modules/pkg/index.js'))).toBe(true);
    // Test-bound before use: the first free block below the ephemeral range.
    expect(ready.portStart).toBeGreaterThanOrEqual(40000);
    expect(ready.portStart).toBeLessThan(49152);
    expect(await readFile(path.join(ready.worktreePath!, '.env'), 'utf8')).toBe(`PORT=${ready.portStart}\n`);
    expect(runCommand).not.toHaveBeenCalled();
    expect(statuses(space.id)).toEqual(['ready']);
    expect(firstPrompt).not.toHaveBeenCalled();
    const steps = database.events
      .list({ types: ['space.setup_step'] })
      .filter((e) => e.subjectId === space.id)
      .map((e) => e.data.step);
    expect(steps).toEqual(['base', 'worktree', 'dependencies', 'files', 'notes', 'ready']);
  });

  it('moves spaces out of the ephemeral port range, keeping the ones that run something', async () => {
    const a = await core.spaces.settled(
      (await core.spaces.start({ projectId, title: 'Old A', start: 'blank' })).id,
    );
    const b = await core.spaces.settled(
      (await core.spaces.start({ projectId, title: 'Old B', start: 'blank' })).id,
    );
    database.db.update(spaces).set({ portStart: 56000 }).where(eq(spaces.id, a.id)).run();
    database.db.update(spaces).set({ portStart: 56110 }).where(eq(spaces.id, b.id)).run();
    await writeFile(
      path.join(a.worktreePath!, '.env'),
      'PORT=56000\nAPI_PORT="56001"\nOTHER_PORT=3000\nNAME=56000\n',
    );
    // Something listens in B's block: B keeps its ports.
    const server = net.createServer();
    await new Promise<void>((r) => server.listen({ host: '0.0.0.0', port: 56113 }, r));
    try {
      const moved = await core.spaces.movePortsOutOfEphemeral();
      expect(moved.map((m) => m.spaceId)).toEqual([a.id]);
      const to = moved[0]!.to;
      expect(to).toBeLessThan(49152);
      expect(core.spaces.get(a.id).portStart).toBe(to);
      expect(core.spaces.get(b.id).portStart).toBe(56110);
      expect(await readFile(path.join(a.worktreePath!, '.env'), 'utf8')).toBe(
        `PORT=${to}\nAPI_PORT="${to + 1}"\nOTHER_PORT=3000\nNAME=56000\n`,
      );
      expect(database.events.list({ types: ['space.ports_moved'] })[0]?.data).toMatchObject({
        from: 56000,
        to,
      });
    } finally {
      await new Promise((r) => server.close(r));
    }
  });

  it('gives two spaces different ports and branches', async () => {
    // Started together, as a double click or a queued start racing a manual one would.
    const [a, b] = await Promise.all([
      core.spaces.start({ projectId, title: 'Same idea', start: 'blank' }),
      core.spaces.start({ projectId, title: 'Same idea', start: 'blank' }),
    ]);
    const [ra, rb] = await Promise.all([core.spaces.settled(a.id), core.spaces.settled(b.id)]);
    expect([ra.status, rb.status]).toEqual(['ready', 'ready']);
    expect(ra.branch).toBe('same-idea');
    expect(rb.branch).toBe('same-idea-2');
    expect(existsSync(ra.worktreePath!) && existsSync(rb.worktreePath!)).toBe(true);
    expect(ra.portStart).not.toBe(rb.portStart);
    expect(await readFile(path.join(rb.worktreePath!, '.env'), 'utf8')).toBe(`PORT=${rb.portStart}\n`);
  });

  it('sends the brief, or asks to explain and stop, as the first prompt', async () => {
    const started = await core.spaces.start({ projectId, title: 'A', brief: 'Add a toggle.' });
    await core.spaces.settled(started.id);
    expect(firstPrompt).toHaveBeenCalledWith(started.id, 'Add a toggle.');
    expect(
      await readFile(path.join(core.spaces.get(started.id).worktreePath!, '.strukt/local/brief.md'), 'utf8'),
    ).toBe('Add a toggle.');
    const waiting = await core.spaces.start({
      projectId,
      title: 'B',
      start: 'set_up_and_wait',
      brief: 'Fix it.',
    });
    await core.spaces.settled(waiting.id);
    expect(firstPrompt).toHaveBeenLastCalledWith(waiting.id, `${EXPLAIN_AND_STOP}\n\nFix it.`);
    // Set up and wait with no brief: nothing to explain, so no turn starts.
    const calls = firstPrompt.mock.calls.length;
    const empty = await core.spaces.start({ projectId, title: 'Empty', start: 'set_up_and_wait' });
    await core.spaces.settled(empty.id);
    expect(firstPrompt).toHaveBeenCalledTimes(calls);
    // A first prompt that can't be sent leaves the space ready and says so.
    firstPrompt.mockRejectedValueOnce(new Error('No API key.'));
    const c = await core.spaces.start({ projectId, title: 'C', brief: 'x' });
    expect((await core.spaces.settled(c.id)).status).toBe('ready');
    expect(database.events.list({ types: ['space.first_prompt_failed'] })).toHaveLength(1);
  });

  it('marks only a failed space blocked, with the error, and Retry runs it again', async () => {
    // A different lockfile on the base means dependencies can't be cloned: the setup command runs.
    await run('checkout', '-q', '-b', 'deps');
    await writeFile(path.join(repo, 'pnpm-lock.yaml'), 'lockfileVersion: 9\nchanged: true\n');
    await run('commit', '-q', '-am', 'deps');
    await run('checkout', '-q', 'main');
    const env = await core.environments.add({ projectId, name: 'Deps', baseBranch: 'deps' });
    runCommand.mockRejectedValueOnce(new Error('The setup command (pnpm install) exited with 1.'));
    const space = await core.spaces.start({
      projectId,
      title: 'Broken',
      environmentId: env.id,
      start: 'blank',
    });
    expect(space.base).toBe('deps');
    const ok = await core.spaces.start({ projectId, title: 'Fine', start: 'blank' });
    const blocked = await core.spaces.settled(space.id);
    expect(blocked).toMatchObject({
      status: 'blocked',
      setupError: 'The setup command (pnpm install) exited with 1.',
      worktreePath: null,
    });
    expect((await core.spaces.settled(ok.id)).status).toBe('ready');
    const folders = (await git(['worktree', 'list'], { cwd: repo })).split('\n').filter(Boolean);
    expect(folders).toHaveLength(2);

    expect(() => core.spaces.retry({ spaceId: ok.id })).toThrow(/Only a space whose setup failed/);
    expect(core.spaces.retry({ spaceId: space.id }).status).toBe('setting_up');
    const fixed = await core.spaces.settled(space.id);
    expect(fixed).toMatchObject({ status: 'ready', setupError: null, branch: 'broken' });
    expect(runCommand).toHaveBeenCalledTimes(2);
    expect(statuses(space.id)).toEqual(['blocked', 'setting_up', 'ready']);
  });

  it('cleans up a failed setup and retries it when the spaces folder is reached through a link', async () => {
    const link = path.join(tmp, 'linked');
    await mkdir(path.join(tmp, 'real-spaces'));
    await symlink(path.join(tmp, 'real-spaces'), link);
    const linked = createCore(database, {
      spaces: { root: path.join(link, 'spaces'), clone: clonefile, runCommand, firstPrompt },
    });
    try {
      await run('checkout', '-q', '-b', 'deps');
      await writeFile(path.join(repo, 'pnpm-lock.yaml'), 'lockfileVersion: 9\nchanged: true\n');
      await run('commit', '-q', '-am', 'deps');
      await run('checkout', '-q', 'main');
      const env = await linked.environments.add({ projectId, name: 'Deps', baseBranch: 'deps' });
      runCommand.mockRejectedValueOnce(new Error('The setup command (pnpm install) exited with 1.'));
      const space = await linked.spaces.start({
        projectId,
        title: 'Linked',
        environmentId: env.id,
        start: 'blank',
      });
      expect((await linked.spaces.settled(space.id)).status).toBe('blocked');
      const left = (await git(['worktree', 'list'], { cwd: repo })).split('\n').filter(Boolean);
      expect(left).toHaveLength(1);
      linked.spaces.retry({ spaceId: space.id });
      expect(await linked.spaces.settled(space.id)).toMatchObject({ status: 'ready', setupError: null });
    } finally {
      await linked.shutdown();
    }
  });

  it('sets up again over the folder a setup the engine stopped in the middle of left', async () => {
    runCommand.mockRejectedValueOnce(new Error('The setup command (pnpm install) exited with 1.'));
    await run('checkout', '-q', '-b', 'deps');
    await writeFile(path.join(repo, 'pnpm-lock.yaml'), 'lockfileVersion: 9\nchanged: true\n');
    await run('commit', '-q', '-am', 'deps');
    await run('checkout', '-q', 'main');
    const env = await core.environments.add({ projectId, name: 'Deps', baseBranch: 'deps' });
    const space = await core.spaces.start({
      projectId,
      title: 'Half made',
      environmentId: env.id,
      start: 'blank',
    });
    expect((await core.spaces.settled(space.id)).status).toBe('blocked');
    // What an engine stopped mid-setup leaves: the branch checked out in a folder of its own.
    const left = path.join(tmp, 'spaces', 'half-made-old');
    await run('worktree', 'add', '-q', left, 'half-made');
    core.spaces.retry({ spaceId: space.id });
    expect(await core.spaces.settled(space.id)).toMatchObject({ status: 'ready', branch: 'half-made' });
    expect(existsSync(left)).toBe(false);
  });

  it('stacks on another space by starting from its branch', async () => {
    const under = await core.spaces.start({ projectId, title: 'Base work', start: 'blank' });
    const ready = await core.spaces.settled(under.id);
    await writeFile(path.join(ready.worktreePath!, 'base.txt'), 'x');
    await git(['add', '.'], { cwd: ready.worktreePath! });
    await git(['commit', '-q', '-m', 'base work'], { cwd: ready.worktreePath!, env: ident });
    const top = await core.spaces.start({ projectId, title: 'On top', stackedOn: under.id, start: 'blank' });
    expect(top).toMatchObject({ base: 'base-work', stackedOn: under.id });
    const done = await core.spaces.settled(top.id);
    expect(existsSync(path.join(done.worktreePath!, 'base.txt'))).toBe(true);
  });

  it('opens an existing branch in a space, once', async () => {
    await run('branch', 'someone-elses-work');
    const space = await core.spaces.start({
      projectId,
      title: 'Review their work',
      fromBranch: 'someone-elses-work',
      start: 'blank',
    });
    expect(space.branch).toBe('someone-elses-work');
    expect((await core.spaces.settled(space.id)).status).toBe('ready');
    expect(database.events.list({ types: ['space.ready'] }).at(-1)!.data.reusedBranch).toBe(true);
    await expect(
      core.spaces.start({ projectId, title: 'Again', fromBranch: 'someone-elses-work' }),
    ).rejects.toThrow(/already has someone-elses-work open/);
    await expect(core.spaces.start({ projectId, title: 'Nope', fromBranch: 'missing' })).rejects.toThrow(
      /no branch called missing/,
    );
  });

  it('waits for your check before opening a branch that changes sealed files, at that commit only', async () => {
    await run('checkout', '-q', '-b', 'agent-tasks');
    await mkdir(path.join(repo, '.vscode'), { recursive: true });
    await writeFile(path.join(repo, '.vscode/tasks.json'), '{"tasks":[]}');
    await run('add', '.vscode/tasks.json');
    await run('commit', '-q', '-m', 'tasks');
    await run('checkout', '-q', 'main');
    const space = await core.spaces.start({
      projectId,
      title: 'Agent work',
      fromBranch: 'agent-tasks',
      start: 'blank',
    });
    const held = await core.spaces.settled(space.id);
    expect(held.status).toBe('blocked');
    expect(held.sealedReview).toMatchObject({ files: ['.vscode/tasks.json'] });
    const sha = held.sealedReview!.sha;
    expect((await core.spaces.sealedChanges({ spaceId: space.id })).diff).toMatch(/\+\{"tasks":\[\]\}/);
    // Retry asks again; only Open anyway at the commit you checked goes on.
    core.spaces.retry({ spaceId: space.id });
    expect((await core.spaces.settled(space.id)).status).toBe('blocked');
    expect(() => core.spaces.openReviewed({ spaceId: space.id, sha: '0'.repeat(40) })).toThrow(/moved since/);
    core.spaces.openReviewed({ spaceId: space.id, sha });
    expect(await core.spaces.settled(space.id)).toMatchObject({ status: 'ready', sealedReview: null });
  });

  it('refuses a branch name you typed that exists, and bad names', async () => {
    await expect(core.spaces.start({ projectId, title: 'x', branch: 'main' })).rejects.toThrow(
      /already exists/,
    );
    await expect(core.spaces.start({ projectId, title: 'x', branch: 'a..b' })).rejects.toThrow(/not a valid/);
    const named = await core.spaces.start({
      projectId,
      title: 'x',
      branch: 'my-branch',
      ticket: 'HBR-12',
      start: 'blank',
    });
    expect(named.ticket).toEqual({ provider: 'manual', id: 'HBR-12', key: 'HBR-12' });
    await core.spaces.settled(named.id);
  });
});

describe.runIf(process.platform === 'darwin')('a space over its life', () => {
  it('archives and restores with uncommitted work, notes and new ports', async () => {
    const space = await core.spaces.start({
      projectId,
      title: 'Keep me',
      brief: 'The plan.',
      start: 'blank',
    });
    const ready = await core.spaces.settled(space.id);
    const folder = ready.worktreePath!;
    await writeFile(path.join(folder, 'package.json'), '{"edited":true}');
    await writeFile(path.join(folder, 'new-file.ts'), 'export const x = 1;');
    await writeFile(path.join(folder, '.strukt/plan.md'), 'step 1');

    const archived = await core.spaces.archive({ spaceId: space.id });
    expect(archived).toMatchObject({ status: 'archived', portStart: null, worktreePath: null });
    expect(archived.checkpoint).toBe(`archive-${space.id}`);
    await core.spaces.settled(space.id);
    expect(existsSync(folder)).toBe(false);
    expect((await git(['branch', '--list', 'keep-me'], { cwd: repo })).trim()).toBe('keep-me');
    // Its port block is free for the next space.
    const other = await core.spaces.start({ projectId, title: 'Other', start: 'blank' });
    expect(other.portStart).toBe(ready.portStart);
    await core.spaces.settled(other.id);

    expect(core.spaces.restore({ spaceId: space.id }).status).toBe('setting_up');
    const back = await core.spaces.settled(space.id);
    expect(back).toMatchObject({ status: 'ready', checkpoint: null, branch: 'keep-me' });
    expect(back.portStart).not.toBe(other.portStart);
    const root = back.worktreePath!;
    expect(await readFile(path.join(root, 'package.json'), 'utf8')).toBe('{"edited":true}');
    expect(await readFile(path.join(root, 'new-file.ts'), 'utf8')).toBe('export const x = 1;');
    expect(await readFile(path.join(root, '.strukt/local/plan.md'), 'utf8')).toBe('step 1');
    expect(await readFile(path.join(root, '.strukt/local/brief.md'), 'utf8')).toBe('The plan.');
    expect(await readFile(path.join(root, '.env'), 'utf8')).toBe(`PORT=${back.portStart}\n`);
    // The work is uncommitted again, not committed by the checkpoint.
    const status = await git(['status', '--porcelain'], { cwd: root });
    expect(status).toContain(' M package.json');
    expect(status).toContain('?? new-file.ts');
    expect(statuses(space.id)).toEqual(['ready', 'archived', 'setting_up', 'ready']);
    expect(() => core.spaces.restore({ spaceId: space.id })).toThrow(/Only an archived space/);
  });

  it('renames the title only and links a ticket', async () => {
    const space = await core.spaces.start({ projectId, title: 'Old name', start: 'blank' });
    await core.spaces.settled(space.id);
    expect(core.spaces.rename({ spaceId: space.id, title: 'New name' })).toMatchObject({
      title: 'New name',
      branch: 'old-name',
    });
    expect(() =>
      core.spaces.rename({ spaceId: space.id, title: 'x', branch: 'new-branch' } as never),
    ).toThrow();
    expect(core.spaces.linkTicket({ spaceId: space.id, ticket: 'HBR-7' }).ticket?.key).toBe('HBR-7');
    expect(core.spaces.linkTicket({ spaceId: space.id, ticket: null }).ticket).toBeNull();
  });

  it('lists spaces paused by a crash until you answer Welcome back', async () => {
    const a = await core.spaces.start({ projectId, title: 'A', start: 'blank' });
    const b = await core.spaces.start({ projectId, title: 'B', start: 'blank' });
    await Promise.all([core.spaces.settled(a.id), core.spaces.settled(b.id)]);
    expect(core.spaces.welcomeBack()).toBeNull();
    core.spaces.setStatus(a.id, 'working');
    core.spaces.setStatus(b.id, 'working');
    const paused = core.spaces.pauseWorking('daemon_stopped_unexpectedly');
    database.events.append({ type: 'daemon.recovered', data: { pausedSpaces: paused } });
    expect(
      core.spaces
        .welcomeBack()
        ?.spaces.map((s) => s.title)
        .sort(),
    ).toEqual(['A', 'B']);
    firstPrompt.mockClear();
    expect((await core.spaces.answerWelcomeBack({ continue: true })).continued.sort()).toEqual(
      [a.id, b.id].sort(),
    );
    expect(firstPrompt).toHaveBeenCalledTimes(2);
    expect(core.spaces.welcomeBack()).toBeNull();
  });
});

describe('without the daemon', () => {
  it('says spaces can only be set up by the daemon', async () => {
    const db = openDatabase({ file: ':memory:' });
    const bare = createCore(db);
    const p = bare.projects.create({ repoPath: '/code/x', name: 'x' });
    await expect(bare.spaces.start({ projectId: p.id, title: 'x' })).rejects.toThrow(
      /only be set up by the daemon/,
    );
    db.close();
  });
});

describe.runIf(process.platform === 'darwin')('starting queued work', () => {
  it('starts the first ready brief the admission check allows, as a space with its brief', async () => {
    const one = core.queue.addBrief({
      title: 'Pricing page',
      projectId,
      instructions: 'Build the pricing page.',
    });
    const two = core.queue.addBrief({
      title: 'Pricing tests',
      projectId,
      instructions: 'Test it.',
      dependsOn: [{ itemId: one.id, policy: 'ready_for_review' }],
    });
    expect(await core.startQueued(() => ({ admit: false, reason: 'All slots are in use' }))).toEqual({
      heldBy: 'All slots are in use',
    });
    const first = await core.startQueued(() => ({ admit: true }));
    expect(first.started).toMatchObject({ itemId: one.id, title: 'Pricing page' });
    const space = await core.spaces.settled(first.started!.spaceId);
    expect(firstPrompt).toHaveBeenCalledWith(space.id, 'Build the pricing page.');
    expect(core.queue.list({ status: ['started'] }).map((i) => i.id)).toEqual([one.id]);
    const created = database.events.list({ types: ['space.created'] }).at(-1)!;
    expect(created.data).toMatchObject({ manual: false, queueItemId: one.id });
    // The second waits for the first to be ready for review, then stacks on it.
    expect(await core.startQueued(() => ({ admit: true }))).toEqual({});
    core.spaces.setStatus(space.id, 'in_review');
    const second = await core.startQueued(() => ({ admit: true }));
    expect(second.started?.itemId).toBe(two.id);
    const stacked = await core.spaces.settled(second.started!.spaceId);
    expect(stacked.stackedOn).toBe(space.id);
  });

  it('moves an item that cannot start back to Todo with the reason', async () => {
    const item = core.queue.addBrief({ title: 'Broken', projectId });
    const failing = createQueueStarter({
      database,
      queue: core.queue,
      spaces: core.spaces,
      lifecycle: {
        start: () => Promise.reject(new Error('A branch called broken already exists.')),
      } as unknown as SpaceLifecycle,
    });
    expect(await failing(() => ({ admit: true }))).toEqual({
      heldBy: "Broken couldn't start: A branch called broken already exists.",
    });
    expect(core.queue.list({ status: ['todo'] }).map((i) => i.id)).toEqual([item.id]);
    expect(database.events.list({ types: ['queue.item_failed'] })).toHaveLength(1);
  });
});
