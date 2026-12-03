import { TRPCClientError } from '@trpc/client';
import { eq, spaces } from '@strukt/db';
import { newToken } from '@strukt/shared';
import { statSync } from 'node:fs';
import { request } from 'node:http';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { errorCodeOf, type ApiErrorData } from './index';
import { startTestDaemon, type TestDaemon } from './test-helpers';

let d: TestDaemon;
beforeEach(async () => {
  d = await startTestDaemon();
});
afterEach(async () => {
  await d.close();
});

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('expected the call to fail');
}

function rawRequest(socketPath: string, path: string, headers: Record<string, string> = {}) {
  return new Promise<{ status: number; body: string }>((resolve, reject) => {
    const req = request({ socketPath, path, headers }, (res) => {
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

describe('transport', () => {
  it('listens on a socket only the owner can open', () => {
    expect(statSync(d.socketPath).mode & 0o777).toBe(0o600);
  });

  it('answers calls that carry the token', async () => {
    const health = await d.client().api.health.query();
    expect(health).toMatchObject({
      ok: true,
      pid: process.pid,
      version: '0.0.0-test',
      activeWork: false,
      runningWork: false,
    });
    // Its own memory and live timers and handles, for leak checks.
    expect(health.process.heapUsed).toBeGreaterThan(0);
    expect(health.process.rss).toBeGreaterThan(health.process.heapUsed);
    expect(Object.values(health.process.resources).every((n) => Number.isInteger(n) && n > 0)).toBe(true);
  });

  it('rejects calls without the token or with a wrong one', async () => {
    const wrong = await rejection(d.client(newToken()).api.health.query());
    expect(wrong).toBeInstanceOf(TRPCClientError);
    expect(errorCodeOf(wrong)).toBe('UNAUTHORIZED');
    expect(errorCodeOf(await rejection(d.client('').api.projects.list.query()))).toBe('UNAUTHORIZED');

    const none = await rawRequest(d.socketPath, '/trpc/health');
    expect(none.status).toBe(401);
    expect(none.body).not.toContain('"ok":true');
    const bad = await rawRequest(d.socketPath, '/trpc/health', { authorization: 'Bearer nope' });
    expect(bad.status).toBe(401);
    const good = await rawRequest(d.socketPath, '/trpc/health', { authorization: `Bearer ${d.token}` });
    expect(good.status).toBe(200);
  });

  it('refuses WebSocket subscriptions without the right token', async () => {
    const client = d.client(newToken());
    const result = await new Promise<string>((resolve) => {
      const sub = client.api.events.subscribe.subscribe(
        {},
        {
          onData: () => resolve('data'),
          onError: () => resolve('error'),
        },
      );
      setTimeout(() => {
        sub.unsubscribe();
        resolve('no data');
      }, 800);
      d.core.events.append({ type: 'should.not.arrive' });
    });
    expect(result).not.toBe('data');
    expect(d.server.connections()).toBe(0);
  });
});

describe('procedures', () => {
  it('gets and sets settings with typed validation errors', async () => {
    const { api } = d.client();
    expect((await api.settings.get.query())['queue.slots.mode']).toBe('auto');
    const after = await api.settings.set.mutate({ key: 'queue.slots.ceiling', value: 8 });
    expect(after['queue.slots.ceiling']).toBe(8);

    const invalid = await rejection(api.settings.set.mutate({ key: 'queue.slots.ceiling', value: 100 }));
    expect(errorCodeOf(invalid)).toBe('INVALID_INPUT');
    expect((invalid as TRPCClientError<never>).message).toMatch(/queue\.slots\.ceiling/);

    const unknownKey = await rejection(api.settings.set.mutate({ key: 'nope' as never, value: 1 }));
    expect(errorCodeOf(unknownKey)).toBe('INVALID_INPUT');
    const data = (unknownKey as TRPCClientError<never>).data as unknown as ApiErrorData;
    expect(data.issues?.[0]?.path).toBe('key');
  });

  it('lists projects and spaces, and adds briefs to the queue', async () => {
    const { api } = d.client();
    const project = d.core.projects.create({ repoPath: '/code/web', name: 'web' });
    d.core.spaces.create({ projectId: project.id, title: 'Fix login', branch: 'fix-login', base: 'main' });
    expect((await api.projects.list.query()).map((p) => p.name)).toEqual(['web']);
    expect((await api.spaces.list.query()).map((s) => s.title)).toEqual(['Fix login']);

    const brief = await api.queue.addBrief.mutate({
      title: 'Dark mode',
      projectId: project.id,
      instructions: 'Add a toggle',
    });
    expect(brief).toMatchObject({ kind: 'brief', status: 'queued', workItem: null });
    expect((await api.queue.list.query()).map((q) => q.id)).toEqual([brief.id]);
    expect((await api.search.query.query({ text: 'toggle' })).map((h) => h.ref)).toEqual([brief.id]);
    expect((await api.health.query()).activeWork).toBe(true);
    expect((await api.health.query()).runningWork).toBe(true);

    const missing = await rejection(api.queue.addBrief.mutate({ title: 'x', projectId: 'nope' }));
    expect(errorCodeOf(missing)).toBe('NOT_FOUND');
    expect((missing as Error).message).toBe('No project with id nope.');
  });

  it('asks the daemon to stop', async () => {
    expect(await d.client().api.daemon.stop.mutate()).toEqual({ stopping: true });
    expect(d.stops).toEqual(['asked']);
  });
});

describe('editor', () => {
  it("opens a space's editor: starts the server and returns where to connect, without the token", async () => {
    const { api } = d.client();
    const project = d.core.projects.create({ repoPath: '/code/web', name: 'web' });
    const space = d.core.spaces.create({
      projectId: project.id,
      title: 'Fix login',
      branch: 'fix',
      base: 'main',
    });

    const noFolder = await rejection(api.editor.open.mutate({ spaceId: space.id }));
    expect(errorCodeOf(noFolder)).toBe('CONFLICT');
    expect(d.editorCalls).toEqual([]);

    d.database.db
      .update(spaces)
      .set({ worktreePath: '/code/web-spaces/fix', portStart: 40100 })
      .where(eq(spaces.id, space.id))
      .run();
    const opened = await api.editor.open.mutate({ spaceId: space.id });
    expect(opened).toEqual({
      spaceId: space.id,
      folder: '/code/web-spaces/fix',
      remoteAuthority: '127.0.0.1:50000',
      commit: 'f'.repeat(40),
      generation: 1,
      // No installs yet: the frame reloads only for extensions installed after it opened.
      extensionsRevision: 0,
      // The space's terminals get its port and the markers the governor reads (R3-4).
      terminalEnv: { STRUKT_SPACE_ID: space.id, STRUKT_PROCESS: 'terminal', PORT: '40100' },
      userData: { settings: '{}', keybindings: '[]', snippets: {} },
    });
    expect(JSON.stringify(opened)).not.toMatch(/token/i);
    expect(await api.editor.status.query()).toMatchObject({ state: 'running', port: 50000, generation: 1 });
    expect(await api.editor.touch.mutate()).toEqual({ ok: true });
    // Warming starts the server ahead of an editor (a no-op while it runs).
    expect(await api.editor.warm.mutate()).toEqual({ running: true });

    expect(await api.editor.stop.mutate()).toEqual({ stopped: true });
    expect(d.editorCalls).toEqual(['start', 'touch', 'start', 'stop']);
    expect(errorCodeOf(await rejection(api.editor.open.mutate({ spaceId: 'nope' })))).toBe('NOT_FOUND');
  });

  it("stops a space's terminals in its folder (ADR 0053)", async () => {
    const { api } = d.client();
    const project = d.core.projects.create({ repoPath: '/code/api', name: 'api' });
    const space = d.core.spaces.create({ projectId: project.id, title: 'Dev', branch: 'dev', base: 'main' });
    d.database.db
      .update(spaces)
      .set({ worktreePath: '/code/api-spaces/dev' })
      .where(eq(spaces.id, space.id))
      .run();
    expect(await api.editor.stopTerminals.mutate({ spaceId: space.id })).toEqual({ stopped: 1 });
    expect(d.terminalStops).toEqual([{ spaceId: space.id, folder: '/code/api-spaces/dev' }]);
    expect(errorCodeOf(await rejection(api.editor.stopTerminals.mutate({ spaceId: 'nope' })))).toBe(
      'NOT_FOUND',
    );
  });
});

describe('editor settings and the import from VS Code', () => {
  it('keeps editor settings for every space and refuses broken ones', async () => {
    const { api } = d.client();
    expect(await api.editor.saveUserData.mutate({ file: 'settings', content: '{ "a": 1 }' })).toEqual({
      saved: true,
      themeChanged: false,
    });
    const broken = await rejection(api.editor.saveUserData.mutate({ file: 'settings', content: '! nope' }));
    expect(errorCodeOf(broken)).toBe('INVALID_INPUT');
    const other = await rejection(
      api.editor.saveUserData.mutate({ file: 'tasks' as 'settings', content: '{}' }),
    );
    expect(errorCodeOf(other)).toBe('INVALID_INPUT');
  });

  it('keeps snippet files for every space, and refuses names with a path', async () => {
    const { api } = d.client();
    expect(await api.editor.saveSnippet.mutate({ name: 'mine.code-snippets', content: '{}' })).toEqual({
      saved: true,
    });
    expect(await api.editor.saveSnippet.mutate({ name: 'mine.code-snippets', content: null })).toEqual({
      saved: true,
    });
    const bad = await rejection(api.editor.saveSnippet.mutate({ name: '../settings.json', content: '{}' }));
    expect(errorCodeOf(bad)).toBe('INVALID_INPUT');
  });

  it('previews, then imports only well-formed extension ids', async () => {
    const { api } = d.client();
    expect(await api.editor.importPreview.query()).toMatchObject({ found: true, settings: { count: 1 } });
    await api.editor.import.mutate({ extensions: ['dbaeumer.vscode-eslint'] });
    expect(d.editorCalls).toContain('import {"extensions":["dbaeumer.vscode-eslint"]}');
    const bad = await rejection(api.editor.import.mutate({ extensions: ['../../etc'] }));
    expect(errorCodeOf(bad)).toBe('INVALID_INPUT');
  });

  it('sets one theme for the app and every editor, and installs only well-formed ids', async () => {
    const { api } = d.client();
    expect(await api.editor.theme.query()).toMatchObject({
      name: 'One Dark Pro Night Flat',
      source: 'default',
    });
    expect(await api.editor.setTheme.mutate({ name: 'Light Modern' })).toMatchObject({
      name: 'Light Modern',
      source: 'chosen',
    });
    // Open windows hear about it, whoever changed it.
    expect(d.core.events.list({ types: ['editor.theme_changed'] }).at(-1)?.data).toEqual({
      name: 'Light Modern',
    });
    await api.editor.installTheme.mutate({ id: 'sand.solarized-sand' });
    expect(d.editorCalls).toEqual(
      expect.arrayContaining(['theme Light Modern', 'install-theme sand.solarized-sand']),
    );
    const bad = await rejection(api.editor.installTheme.mutate({ id: '../../etc' }));
    expect(errorCodeOf(bad)).toBe('INVALID_INPUT');
    expect(await api.editor.searchThemes.query({ query: 'sand' })).toEqual({ results: [], error: null });
  });
});

describe('run', () => {
  it("runs the project's run command in the space's folder with its first port", async () => {
    const { api } = d.client();
    const project = d.core.projects.create({ repoPath: '/code/shop', name: 'shop' });
    const space = d.core.spaces.create({
      projectId: project.id,
      title: 'Run it',
      branch: 'run',
      base: 'main',
    });
    expect(await api.run.status.query({ spaceId: space.id })).toMatchObject({ state: 'idle', lines: [] });
    expect(errorCodeOf(await rejection(api.run.start.mutate({ spaceId: space.id })))).toBe('CONFLICT');

    d.database.db
      .update(spaces)
      .set({ worktreePath: '/code/shop-spaces/run', portStart: 56010 })
      .where(eq(spaces.id, space.id))
      .run();
    const noCommand = await rejection(api.run.start.mutate({ spaceId: space.id }));
    expect(errorCodeOf(noCommand)).toBe('CONFLICT');
    expect(String(noCommand)).toMatch(/no run command/);

    d.core.projects.update({ projectId: project.id, commands: { run: 'pnpm dev' } });
    expect(await api.run.start.mutate({ spaceId: space.id })).toMatchObject({
      state: 'running',
      command: 'pnpm dev',
      port: 56010,
    });
    expect(await api.run.stop.mutate({ spaceId: space.id })).toMatchObject({ state: 'stopped' });
    expect(await api.run.restart.mutate({ spaceId: space.id })).toMatchObject({ state: 'running' });
    expect(errorCodeOf(await rejection(api.run.status.query({ spaceId: 'nope' })))).toBe('NOT_FOUND');
    // Without the daemon's socket reader, what the Run command printed still shows.
    expect(await api.spaces.listening.query({ spaceId: space.id })).toMatchObject({
      spaceId: space.id,
      portStart: 56010,
      ports: [],
    });
    expect(errorCodeOf(await rejection(api.spaces.listening.query({ spaceId: 'nope' })))).toBe('NOT_FOUND');
  });
});

describe('triggers', () => {
  it('schedules a brief with flat fields, changes it, runs it now and removes it', async () => {
    const { api } = d.client();
    const project = d.core.projects.create({ repoPath: '/code/shop', name: 'shop' });
    const trigger = await api.triggers.add.mutate({
      title: 'Weekly cleanup',
      projectId: project.id,
      cron: '0 9 * * mon',
      runMode: 'fast',
    });
    expect(trigger).toMatchObject({
      when: { kind: 'cron', cron: '0 9 * * mon' },
      options: { runMode: 'fast' },
    });
    const bad = await rejection(
      api.triggers.add.mutate({ title: 'x', projectId: project.id, everyMinutes: 10, event: 'pr_merged' }),
    );
    expect(errorCodeOf(bad)).toBe('INVALID_INPUT');
    const changed = await api.triggers.update.mutate({
      triggerId: trigger.id,
      event: 'pr_merged',
      mode: 'ai',
    });
    expect(changed).toMatchObject({ when: { kind: 'event', event: 'pr_merged' }, nextRunAt: null });
    expect(changed.options).toEqual({ runMode: 'fast', mode: 'ai' });
    const item = await api.triggers.runNow.mutate({ triggerId: trigger.id });
    expect(item).toMatchObject({ title: 'Weekly cleanup', triggerId: trigger.id });
    expect(await api.triggers.list.query({ projectId: project.id })).toHaveLength(1);
    await api.triggers.remove.mutate({ triggerId: trigger.id });
    expect(errorCodeOf(await rejection(api.triggers.get.query({ triggerId: trigger.id })))).toBe('NOT_FOUND');
  });
});

describe('events subscription', () => {
  it('replays after a sequence number, then streams live events in order', async () => {
    const { api } = d.client();
    d.core.events.append({ type: 'one' });
    d.core.events.append({ type: 'two' });
    const seen: string[] = [];
    const done = new Promise<void>((resolve, reject) => {
      const sub = api.events.subscribe.subscribe(
        { afterSeq: 1 },
        {
          onStarted: () => {
            setTimeout(() => {
              d.core.events.append({ type: 'three' });
              d.core.events.append({ type: 'skip.me' });
              d.core.events.append({ type: 'four' });
            }, 50);
          },
          onData: ({ data }) => {
            seen.push(data.type);
            if (data.type === 'four') {
              sub.unsubscribe();
              resolve();
            }
          },
          onError: reject,
        },
      );
    });
    await done;
    expect(seen).toEqual(['two', 'three', 'skip.me', 'four']);
  });

  it('counts a subscriber that shows notifications itself while it is subscribed (ADR 0018)', async () => {
    const { api } = d.client();
    expect(d.core.notificationClients.count()).toBe(0);
    // A callback keeps it a plain subscription: with none, tRPC returns an async iterator.
    const plain = api.events.subscribe.subscribe({ types: ['x'] }, { onData: () => {} });
    await new Promise<void>((resolve, reject) => {
      const sub = api.events.subscribe.subscribe(
        { types: ['notification.sent'], showsNotifications: true },
        {
          onStarted: () => {
            setTimeout(() => {
              d.core.events.append({ type: 'notification.sent', data: { title: 't' } });
            }, 50);
          },
          onData: () => {
            expect(d.core.notificationClients.count()).toBe(1);
            sub.unsubscribe();
            resolve();
          },
          onError: reject,
        },
      );
    });
    await expect.poll(() => d.core.notificationClients.count()).toBe(0);
    plain.unsubscribe();
  });

  it('filters by type and counts the connection', async () => {
    const { api } = d.client();
    const seen: string[] = [];
    await new Promise<void>((resolve, reject) => {
      const sub = api.events.subscribe.subscribe(
        { types: ['queue.brief_added'] },
        {
          onStarted: () => {
            setTimeout(() => {
              expect(d.server.connections()).toBe(1);
              const project = d.core.projects.create({ repoPath: '/r', name: 'r' });
              d.core.queue.addBrief({ title: 'b', projectId: project.id });
            }, 50);
          },
          onData: ({ data, id }) => {
            seen.push(data.type);
            expect(Number(id)).toBe(data.seq);
            sub.unsubscribe();
            resolve();
          },
          onError: reject,
        },
      );
    });
    expect(seen).toEqual(['queue.brief_added']);
  });
});
