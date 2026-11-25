import { openDatabase, type Database } from '@strukt/db';
import { StruktError } from '@strukt/shared';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createCore, type Core } from './index';

let database: Database;
let core: Core;
beforeEach(() => {
  database = openDatabase({ file: ':memory:' });
  core = createCore(database);
});
afterEach(() => database.close());

function project(name = 'web') {
  return core.projects.create({ repoPath: `/code/${name}`, name });
}

describe('settings', () => {
  it('returns defaults when nothing is stored', () => {
    const s = core.settings.get();
    expect(s['queue.slots.mode']).toBe('auto');
    expect(s['queue.slots.ceiling']).toBe(4);
    expect(s['telemetry.enabled']).toBe(false);
  });

  it('layers global, project and space values', () => {
    const p = project();
    const space = core.spaces.create({ projectId: p.id, title: 't', branch: 'b', base: 'main' });
    core.settings.set({ key: 'spaces.runMode', value: 'fast' });
    core.settings.set({ key: 'queue.slots.ceiling', value: 6 });
    core.settings.set({ key: 'spaces.runMode', value: 'normal', scope: { scope: 'project', id: p.id } });
    core.settings.set({ key: 'spaces.decideMode', value: 'auto', scope: { scope: 'space', id: space.id } });

    expect(core.settings.get()['spaces.runMode']).toBe('fast');
    expect(core.settings.get({ projectId: p.id })['spaces.runMode']).toBe('normal');
    const forSpace = core.settings.get({ spaceId: space.id });
    expect(forSpace).toMatchObject({
      'spaces.runMode': 'normal',
      'spaces.decideMode': 'auto',
      'queue.slots.ceiling': 6,
    });
  });

  it('gives new queue items the run and decide defaults unless they say', () => {
    const p = project();
    const other = project('api');
    core.settings.set({ key: 'spaces.runMode', value: 'fast' });
    core.settings.set({ key: 'spaces.decideMode', value: 'auto', scope: { scope: 'project', id: other.id } });
    expect(core.queue.addBrief({ title: 'a', projectId: p.id })).toMatchObject({
      runMode: 'fast',
      decideMode: 'ask',
    });
    expect(core.queue.addBrief({ title: 'b', projectId: other.id })).toMatchObject({
      runMode: 'fast',
      decideMode: 'auto',
    });
    expect(
      core.queue.addBrief({ title: 'c', projectId: p.id, runMode: 'normal', decideMode: 'auto' }),
    ).toMatchObject({ runMode: 'normal', decideMode: 'auto' });
  });

  it('gives new queue items the approval level of the app or the project unless they say', () => {
    const p = project();
    const other = project('api');
    expect(core.settings.get()['spaces.autonomy']).toBe('medium');
    core.settings.set({ key: 'spaces.autonomy', value: 'light', scope: { scope: 'project', id: other.id } });
    expect(core.queue.addBrief({ title: 'a', projectId: p.id }).autonomy).toBe('medium');
    expect(core.queue.addBrief({ title: 'b', projectId: other.id }).autonomy).toBe('light');
    expect(core.queue.addBrief({ title: 'c', projectId: p.id, autonomy: 'full' }).autonomy).toBe('full');
    const item = core.queue.addBrief({ title: 'd', projectId: p.id });
    expect(core.queue.update({ itemId: item.id, autonomy: 'light' }).autonomy).toBe('light');
    expect(() => core.settings.set({ key: 'spaces.autonomy', value: 'yolo' })).toThrow(StruktError);
  });

  it('changes a space’s approval level and records it in Activity', () => {
    const p = project();
    const space = core.spaces.create({ projectId: p.id, title: 't', branch: 'b', base: 'main' });
    expect(space.autonomy).toBe('medium');
    expect(core.spaces.setAutonomy({ spaceId: space.id, autonomy: 'full' }).autonomy).toBe('full');
    // The same level again changes nothing and records nothing.
    core.spaces.setAutonomy({ spaceId: space.id, autonomy: 'full' });
    expect(core.events.list({ types: ['space.autonomy_changed'] }).map((e) => e.data)).toEqual([
      { from: 'medium', to: 'full', title: 't' },
    ]);
    expect(() => core.spaces.setAutonomy({ spaceId: space.id, autonomy: 'max' as never })).toThrow();
  });

  it('rejects unknown keys and invalid values, and records changes as events', () => {
    expect(() => core.settings.set({ key: 'nope' as never, value: 1 })).toThrow();
    expect(() => core.settings.set({ key: 'queue.slots.ceiling', value: 99 })).toThrow(StruktError);
    expect(() => core.settings.set({ key: 'telemetry.enabled', value: true })).toThrow(StruktError);
    core.settings.set({ key: 'queue.paused', value: true });
    expect(core.events.list({ types: ['settings.changed'] })[0]?.data).toEqual({
      key: 'queue.paused',
      value: true,
    });
  });
});

describe('projects', () => {
  it('lists projects with their repo, sharing one repo between apps', () => {
    const a = core.projects.create({
      repoPath: '/code/mono',
      name: 'web',
      appPath: 'apps/web',
      kind: 'monorepo',
    });
    const b = core.projects.create({ repoPath: '/code/mono', name: 'api', appPath: 'apps/api' });
    expect(a.repoId).toBe(b.repoId);
    expect(core.projects.list().map((p) => [p.name, p.repoPath])).toEqual([
      ['api', '/code/mono'],
      ['web', '/code/mono'],
    ]);
    expect(() => core.projects.get('missing')).toThrow(/No project/);
  });

  describe('in a real repo', () => {
    let root: string;
    const g = (...args: string[]) =>
      execFileSync('git', ['-C', root, '-c', 'user.email=t@t', '-c', 'user.name=t', ...args]);
    beforeEach(() => {
      root = mkdtempSync(join(tmpdir(), 'strukt-proj-'));
      writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'shop', scripts: { dev: 'vite' } }));
      g('init', '-q', '-b', 'main');
      g('add', '.');
      g('commit', '-qm', 'init');
    });
    afterEach(() => rmSync(root, { recursive: true, force: true }));

    it('saves a new project to .strukt/ when asked, and reads it back when the repo is added', async () => {
      const [p] = await core.projects.add({
        repoPath: root,
        projects: [{ appPath: '.', name: 'Shop', commands: { run: 'pnpm dev' } }],
        saveInRepo: true,
      });
      const file = JSON.parse(readFileSync(join(root, '.strukt', 'project.json'), 'utf8')) as {
        project: { name: string; commands: { run: string } };
      };
      expect(file.project).toMatchObject({ name: 'Shop', commands: { run: 'pnpm dev' } });
      // Someone else adding the repo gets the saved name and commands.
      const other = createCore(openDatabase({ file: ':memory:' }));
      const found = await other.projects.inspect({ path: root });
      expect(found.saved['.']).toMatchObject({ name: 'Shop', commands: { run: 'pnpm dev' } });
      expect(p!.name).toBe('Shop');
    });

    it('copies a logo into .strukt/icons/, serves it, and can go back to the detected icon', async () => {
      const [p] = await core.projects.add({ repoPath: root });
      const img = join(root, '..', `logo-${Date.now()}.png`);
      writeFileSync(img, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
      const set = await core.projects.setLogo({ projectId: p!.id, file: img });
      expect(set.icon).toEqual({ kind: 'file', path: '.strukt/icons/project.png', chosen: true });
      expect((await core.projects.icon({ projectId: p!.id }))?.dataUrl).toMatch(/^data:image\/png;base64,/);
      await expect(
        core.projects.setLogo({ projectId: p!.id, file: join(root, 'package.json') }),
      ).rejects.toThrow(/Pick a PNG/);
      expect((await core.projects.setLogo({ projectId: p!.id, file: null })).icon?.kind).toBe('letter');
      rmSync(img, { force: true });
    });

    it('lists branches newest first, without the default branch, marking ones in use', async () => {
      g('switch', '-qc', 'board');
      writeFileSync(join(root, 'board.txt'), 'x');
      g('add', '.');
      g('commit', '-qm', 'Board columns');
      g('switch', '-q', 'main');
      g('branch', 'old', 'main');
      const [p] = await core.projects.add({ repoPath: root });
      const list = await core.projects.branches({ projectId: p!.id }, new Set(['old']));
      expect(list.map((b) => b.name)).toEqual(expect.arrayContaining(['board', 'old']));
      expect(list.find((b) => b.name === 'main')).toBeUndefined();
      expect(list.find((b) => b.name === 'board')).toMatchObject({ subject: 'Board columns', inUse: false });
      expect(list.find((b) => b.name === 'old')?.inUse).toBe(true);
    });
  });
});

describe('queue', () => {
  it('adds briefs with no ticket to the end of the queue', () => {
    const p = project();
    const first = core.queue.addBrief({ title: 'Dark mode', projectId: p.id, instructions: 'Add a toggle' });
    const second = core.queue.addBrief({
      title: 'Empty states',
      projectId: p.id,
      dependsOn: [{ itemId: first.id }],
    });
    const later = core.queue.addBrief({ title: 'Someday', projectId: p.id, saveForLater: true });
    expect(first).toMatchObject({ kind: 'brief', status: 'queued', workItem: null, runMode: 'normal' });
    expect(second.position).toBeGreaterThan(first.position);
    expect(second.dependsOn).toEqual([{ itemId: first.id, policy: 'ready_for_review' }]);
    expect(later.status).toBe('todo');
    expect(core.queue.list().map((q) => q.title)).toEqual(['Dark mode', 'Empty states', 'Someday']);
    expect(core.queue.list({ status: ['todo'] }).map((q) => q.title)).toEqual(['Someday']);
    expect(core.search.query('toggle').map((h) => h.ref)).toEqual([first.id]);
  });

  it('refuses briefs for unknown projects, environments or dependencies', () => {
    const p = project();
    expect(() => core.queue.addBrief({ title: 'x', projectId: 'nope' })).toThrow(/No project/);
    expect(() => core.queue.addBrief({ title: 'x', projectId: p.id, environmentId: 'env' })).toThrow(
      /isn't part of this project/,
    );
    expect(() => core.queue.addBrief({ title: 'x', projectId: p.id, dependsOn: [{ itemId: 'q' }] })).toThrow(
      /isn't in the queue/,
    );
    expect(() => core.queue.addBrief({ title: '  ', projectId: p.id })).toThrow(/title/);
    expect(core.queue.list()).toEqual([]);
  });
});

describe('spaces and activity', () => {
  it('pauses working spaces after a crash and records why', () => {
    const p = project();
    const working = core.spaces.create({
      projectId: p.id,
      title: 'a',
      branch: 'a',
      base: 'main',
      status: 'working',
    });
    const waiting = core.spaces.create({
      projectId: p.id,
      title: 'b',
      branch: 'b',
      base: 'main',
      status: 'waiting',
    });
    expect(core.spaces.pauseWorking('daemon_stopped_unexpectedly')).toEqual([working.id]);
    expect(core.spaces.get(working.id).status).toBe('paused');
    expect(core.spaces.get(waiting.id).status).toBe('waiting');
    const event = core.events.list({ subjectId: working.id, types: ['space.status_changed'] })[0];
    expect(event?.data).toMatchObject({ to: 'paused', reason: 'daemon_stopped_unexpectedly' });
  });

  it('counts queued items and active spaces as work', () => {
    const p = project();
    expect(core.hasActiveWork()).toBe(false);
    const s = core.spaces.create({
      projectId: p.id,
      title: 'a',
      branch: 'a',
      base: 'main',
      status: 'working',
    });
    expect(core.hasActiveWork()).toBe(true);
    core.spaces.setStatus(s.id, 'in_review');
    expect(core.hasActiveWork()).toBe(false);
    core.queue.addBrief({ title: 'later', projectId: p.id, saveForLater: true });
    expect(core.hasActiveWork()).toBe(false);
    core.queue.addBrief({ title: 'now', projectId: p.id });
    expect(core.hasActiveWork()).toBe(true);
  });

  it('counts only spaces setting up or working as running work for the quit question', () => {
    const p = project();
    expect(core.hasRunningWork()).toBe(false);
    const s = core.spaces.create({
      projectId: p.id,
      title: 'a',
      branch: 'a',
      base: 'main',
      status: 'setting_up',
    });
    expect(core.hasRunningWork()).toBe(true);
    core.spaces.setStatus(s.id, 'working');
    expect(core.hasRunningWork()).toBe(true);
    // Waiting for you after a turn, in review or paused: nothing runs, so quitting doesn't ask.
    for (const status of ['waiting', 'ready', 'blocked', 'in_review', 'paused', 'done'] as const) {
      core.spaces.setStatus(s.id, status);
      expect(core.hasRunningWork(), status).toBe(false);
    }
    // The daemon still counts a waiting space as active, so it doesn't stop while you are needed.
    core.spaces.setStatus(s.id, 'waiting');
    expect(core.hasActiveWork()).toBe(true);
    core.queue.addBrief({ title: 'now', projectId: p.id });
    expect(core.hasRunningWork()).toBe(true);
  });

  it('hides archived spaces unless asked', () => {
    const p = project();
    const s = core.spaces.create({ projectId: p.id, title: 'a', branch: 'a', base: 'main' });
    core.spaces.setStatus(s.id, 'archived');
    expect(core.spaces.list()).toEqual([]);
    expect(core.spaces.list({ includeArchived: true })).toHaveLength(1);
  });
});
