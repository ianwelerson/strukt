import { createDaemonClient } from '@strukt/api';
import { createLogger } from '@strukt/shared';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createUserDataStore } from '@strukt/editor';
import { afterEach, describe, expect, it } from 'vitest';
import { FakeProcesses, MB, SELF } from '@strukt/governor';
import { runDaemon, type RunningDaemon } from './daemon';
import type { SecurityTool } from './keychain';

const log = createLogger({ level: 'silent' });
const running: RunningDaemon[] = [];
const dirs: string[] = [];

async function inProcess(options: Parameters<typeof runDaemon>[0] = {}): Promise<RunningDaemon> {
  const home = mkdtempSync(join(tmpdir(), 'strukt-dmn-'));
  dirs.push(home);
  const daemon = await runDaemon({
    home,
    log,
    config: (c) => ({ ...c, engine: { ...c.engine, tickMs: 50 } }),
    ...options,
  });
  if (daemon.status !== 'running') throw new Error('expected a fresh daemon');
  running.push(daemon);
  return daemon;
}

afterEach(async () => {
  for (const d of running.splice(0)) await d.stop('asked');
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('daemon engine wiring', () => {
  it('keeps ticking when a step fails, and reports the heartbeat', async () => {
    const daemon = await inProcess({
      extraSteps: [
        {
          name: 'broken',
          run: () => {
            throw new Error('step bug');
          },
        },
      ],
    });
    // Wait for the ticks rather than a fixed time: a loaded machine runs fewer per 300 ms.
    const deadline = Date.now() + 5000;
    while (daemon.engine.stats().ticks < 3 && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 25));
    }
    const stats = daemon.engine.stats();
    expect(stats.ticks).toBeGreaterThanOrEqual(3);
    expect(stats.steps.broken?.failures).toBe(stats.steps.broken?.runs);
    expect(stats.steps['idle check']?.failures).toBe(0);

    const client = createDaemonClient({ socketPath: daemon.info.socket, token: daemon.info.token });
    const health = await client.api.health.query();
    expect(health.lastTickAgeMs).not.toBeNull();
    expect(health.lastTickAgeMs!).toBeLessThan(1000);
    await client.close();
  });

  it('runs housekeeping jobs from the engine and speeds up when you are back', async () => {
    let runs = 0;
    const daemon = await inProcess({
      housekeepingJobs: [{ name: 'count', intervalMs: 60_000, run: () => void runs++ }],
    });
    await new Promise((r) => setTimeout(r, 150));
    expect(runs).toBe(1);
    const client = createDaemonClient({ socketPath: daemon.info.socket, token: daemon.info.token });
    await client.api.presence.active.mutate();
    expect(daemon.housekeeping.isAway(Date.now())).toBe(false);
    await client.close();
  });

  it('stops through the engine when asked over the API', async () => {
    const daemon = await inProcess();
    const client = createDaemonClient({ socketPath: daemon.info.socket, token: daemon.info.token });
    await client.api.daemon.stop.mutate();
    await client.close();
    expect(await daemon.stopped).toBe('asked');
    running.splice(running.indexOf(daemon), 1);
  });

  it('reports the editor server and stops it with the daemon', async () => {
    const calls: string[] = [];
    const editor = {
      start: async () => {
        calls.push('start');
        return {
          port: 50001,
          remoteAuthority: '127.0.0.1:50001',
          connectionToken: 't',
          commit: 'c',
          pid: 1,
          generation: 1,
        };
      },
      stop: async () => void calls.push('stop'),
      connection: () => null,
      touch: () => void calls.push('touch'),
      prepare: async () => void calls.push('prepare'),
      installExtensions: async (ids: string[]) => {
        calls.push(`install ${ids.join(',')}`);
        return { installed: ids, failed: [] };
      },
      installedExtensions: () => [],
      status: () => ({
        state: 'stopped' as const,
        pid: null,
        port: null,
        restarts: 0,
        lastError: null,
        generation: 0,
        stoppedBecause: null,
        install: null,
      }),
    };
    const daemon = await inProcess({ editor });
    expect(daemon.editor).toBe(editor);
    const client = createDaemonClient({ socketPath: daemon.info.socket, token: daemon.info.token });
    const status = await client.api.editor.status.query();
    expect(status).toMatchObject({ state: 'stopped', versions: { workbench: '38.1.3', vscode: '1.142.0' } });
    await client.close();
    await daemon.stop('asked');
    running.splice(running.indexOf(daemon), 1);
    expect(calls).toEqual(['stop']);
  });

  it('imports from VS Code into settings every editor opens with', async () => {
    const fixture = fileURLToPath(new URL('../../../packages/editor/test/fixtures/vscode', import.meta.url));
    const installs: string[][] = [];
    const editor = {
      start: async () => ({
        port: 50001,
        remoteAuthority: '127.0.0.1:50001',
        connectionToken: 't',
        commit: 'c',
        pid: 1,
        generation: 1,
      }),
      stop: async () => {},
      connection: () => null,
      touch: () => {},
      prepare: async () => {},
      installExtensions: async (ids: string[]) => {
        installs.push(ids);
        return { installed: ids, failed: [] };
      },
      installedExtensions: () => installs.flat(),
      status: () => ({
        state: 'stopped' as const,
        pid: null,
        port: null,
        restarts: 0,
        lastError: null,
        generation: 0,
        stoppedBecause: null,
        install: null,
      }),
    };
    const daemon = await inProcess({
      editor,
      vscode: { userDir: join(fixture, 'User'), extensionsDir: join(fixture, 'extensions') },
      lookupExtension: async (id) =>
        id.includes('missing') ? { found: false } : { found: true, version: '1.0.0', name: id },
    });
    const client = createDaemonClient({ socketPath: daemon.info.socket, token: daemon.info.token });
    const preview = await client.api.editor.importPreview.query();
    expect(preview.extensions.map((e) => [e.id, e.onOpenVsx])).toEqual([
      ['dbaeumer.vscode-eslint', true],
      ['esbenp.prettier-vscode', true],
      ['some.missing-extension', false],
    ]);
    const found = preview.extensions.filter((e) => e.onOpenVsx).map((e) => e.id);
    const result = await client.api.editor.import.mutate({ extensions: found });
    // Extensions install afterwards, in the background, one at a time.
    expect(result).toMatchObject({ settings: 5, keybindings: 2, snippets: 1, queued: found });
    for (let i = 0; i < 100 && installs.length < found.length; i++)
      await new Promise((r) => setTimeout(r, 10));
    expect(installs).toEqual(found.map((id) => [id]));

    // Every space's editor opens with them (without the secrets VS Code had).
    const data = createUserDataStore(join(daemon.boot.paths.home, 'editor')).forFrame();
    expect(data.settings).toContain('JetBrainsMonoNL Nerd Font');
    expect(data.settings).not.toContain('fake');
    expect(Object.keys(data.snippets)).toEqual(['typescript.json']);
    const again = await client.api.editor.importPreview.query();
    expect(again.last).toMatchObject({ settings: 5, extensions: { total: 3, onOpenVsx: 2 } });
    expect(again.extensions.filter((e) => e.installed)).toHaveLength(2);
    await client.close();
  });
});

describe('the memory governor in the engine', () => {
  it('samples, reports memory and slots over the API, and changes slots', async () => {
    const procs = new FakeProcesses();
    const memory = { free: 0.52, swap: 0.12, pressure: 1, total: 32 * 1024 * MB };
    const daemon = await inProcess({
      governor: {
        memory: () => ({ ...memory }),
        processes: procs,
        selfPid: SELF,
        signal: (p, s) => procs.signal(p, s),
        power: undefined,
      },
    });
    await new Promise((r) => setTimeout(r, 200));
    const stats = daemon.engine.stats();
    for (const step of ['sample memory', 'govern memory', 'admit one queued item', 'keep awake'])
      expect(stats.steps[step]?.failures, step).toBe(0);
    const client = createDaemonClient({ socketPath: daemon.info.socket, token: daemon.info.token });
    const status = await client.api.governor.status.query();
    expect(status.memory).toMatchObject({ free: 0.52, swap: 0.12, level: 'ok' });
    expect(status.slots).toMatchObject({ mode: 'auto', capacity: 4, used: 0, memoryAllows: 1 });
    const slots = await client.api.governor.setSlots.mutate({ mode: 'fixed', fixed: 3, paused: true });
    expect(slots).toMatchObject({ mode: 'fixed', capacity: 3, queuePaused: true });
    memory.free = 0.2;
    await new Promise((r) => setTimeout(r, 150));
    expect((await client.api.governor.status.query()).memory.level).toBe('tight');
    const timeline = await client.api.governor.timeline.query({ window: '15m' });
    expect(timeline.points.length).toBeGreaterThanOrEqual(1);
    expect(timeline.events.map((e) => e.type)).toContain('governor.level_changed');
    expect(await client.api.governor.processes.query()).toMatchObject({ spaces: [] });
    await client.close();
  });

  it('with pacing off, still reports the level but the core acts on OK; priority persists (ADR 0038)', async () => {
    const procs = new FakeProcesses();
    const memory = { free: 0.1, swap: 0.5, pressure: 4, total: 32 * 1024 * MB };
    const daemon = await inProcess({
      governor: {
        memory: () => ({ ...memory }),
        processes: procs,
        selfPid: SELF,
        signal: (p, s) => procs.signal(p, s),
        power: undefined,
      },
    });
    const client = createDaemonClient({ socketPath: daemon.info.socket, token: daemon.info.token });
    await new Promise((r) => setTimeout(r, 150));
    expect(daemon.core.memory.level()).toBe('critical');
    expect(await client.api.governor.setPacing.mutate({ on: false })).toEqual({ pacing: false });
    await new Promise((r) => setTimeout(r, 150));
    const status = await client.api.governor.status.query();
    expect(status).toMatchObject({ pacing: false, memory: { level: 'critical' }, editorsAsleep: false });
    expect(status.slots.waiting).toEqual([]);
    expect(daemon.core.memory.level()).toBe('ok');
    expect(daemon.core.settings.get()['memory.pacing']).toBe(false);
    const events = await client.api.governor.timeline.query({ window: '15m' });
    expect(events.events.map((e) => e.type)).toContain('governor.pacing');

    const projectId = daemon.core.projects.create({ repoPath: daemon.boot.paths.home, name: 'web' }).id;
    const spaceId = daemon.core.spaces.create({
      projectId,
      title: 'Hot fix',
      branch: 'fix',
      base: 'main',
    }).id;
    expect(await client.api.spaces.setPriority.mutate({ spaceId, priority: true })).toMatchObject({
      priority: true,
    });
    const listed = await client.api.spaces.list.query({});
    expect(listed.find((x) => x.id === spaceId)?.priority).toBe(true);

    await client.api.governor.setPacing.mutate({ on: true });
    await new Promise((r) => setTimeout(r, 150));
    expect(daemon.core.memory.level()).toBe('critical');
    await client.close();
  });
});

describe('notifications while the app is closed (ADR 0018)', () => {
  it.runIf(process.platform === 'darwin')(
    'posts only while no app is subscribed, and never with notifications off',
    async () => {
      const posted: string[][] = [];
      const daemon = await inProcess({ notifyRunner: async (_c, args) => void posted.push(args) });
      await daemon.core.notifier.send({ title: 'Something needs you' });
      expect(posted).toHaveLength(1);

      const client = createDaemonClient({ socketPath: daemon.info.socket, token: daemon.info.token });
      const sub = client.api.events.subscribe.subscribe(
        { types: ['notification.sent'], showsNotifications: true },
        // A callback keeps it a plain subscription: with none, tRPC returns an async iterator.
        { onData: () => {} },
      );
      await expect.poll(() => daemon.core.notificationClients.count()).toBe(1);
      await daemon.core.notifier.send({ title: 'The app shows this one' });
      expect(posted).toHaveLength(1);
      sub.unsubscribe();
      await expect.poll(() => daemon.core.notificationClients.count()).toBe(0);

      daemon.core.settings.set({ key: 'notifications.enabled', value: false });
      await daemon.core.notifier.send({ title: 'Off' });
      expect(posted).toHaveLength(1);
      await client.close();
    },
  );
});

describe('secrets of a test data folder (F-SEC-2)', () => {
  it.runIf(process.platform === 'darwin')(
    'keeps them under its own Keychain service, never the default one, and says which',
    async () => {
      const calls: string[] = [];
      const securityTool: SecurityTool = {
        run: async (args) => {
          calls.push(args.join(' '));
          throw Object.assign(new Error('exit 44'), { code: 44 });
        },
        interactive: async (command) => void calls.push(command),
      };
      const daemon = await inProcess({ securityTool });
      const client = createDaemonClient({ socketPath: daemon.info.socket, token: daemon.info.token });
      const health = await client.api.health.query();
      expect(health.dataDir).toBe(daemon.boot.paths.home);
      expect(health.secrets).toMatchObject({ kind: 'keychain' });
      const service = (health.secrets as { service: string }).service;
      expect(service).toMatch(/^Strukt \([0-9a-f]{12}\)$/);
      // Forgetting a key goes to the Keychain: under this folder's service only.
      await client.api.integrations.disconnect.mutate({ providerId: 'linear' }).catch(() => {});
      await client.close();
      expect(calls.length).toBeGreaterThan(0);
      for (const c of calls) {
        expect(c).toContain(service);
        expect(c).not.toContain('-s Strukt -a');
        expect(c).not.toContain('-s "Strukt"');
      }
    },
  );
});
