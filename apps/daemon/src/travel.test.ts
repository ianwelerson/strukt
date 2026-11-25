import { createDaemonClient } from '@strukt/api';
import { ProviderRegistry, requestJson } from '@strukt/providers';
import { createFakeProvider } from '@strukt/providers/testing';
import { createLogger } from '@strukt/shared';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { probeFromEnv } from './connectivity';
import { runDaemon, type RunningDaemon } from './daemon';

const log = createLogger({ level: 'silent' });
const dirs: string[] = [];
let daemon: RunningDaemon | undefined;

afterEach(async () => {
  await daemon?.stop('asked');
  daemon = undefined;
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const temp = () => {
  const dir = mkdtempSync(join(tmpdir(), 'strukt-dmn-travel-'));
  dirs.push(dir);
  return dir;
};

describe('Travel mode in the daemon', () => {
  it('notices it went offline, keeps calls on the Mac, and delivers held messages on return', async () => {
    const net = { up: true };
    const fake = createFakeProvider({ id: 'claude' });
    const providers = new ProviderRegistry().register(
      { kind: 'agent', id: 'claude', displayName: 'Fake', auth: 'none', tested: true },
      fake,
    );
    const started = await runDaemon({
      home: temp(),
      log,
      providers,
      housekeepingJobs: [],
      governor: false,
      connectivityProbe: async () => net.up,
    });
    if (started.status !== 'running') throw new Error('expected a fresh daemon');
    daemon = started;
    const folder = temp();
    const project = daemon.core.projects.create({ repoPath: folder, name: 'web' });
    const space = daemon.core.spaces.create({
      projectId: project.id,
      title: 'T',
      branch: 'b',
      base: 'main',
      worktreePath: folder,
    });
    const app = createDaemonClient({ socketPath: daemon.info.socket, token: daemon.info.token });

    net.up = false;
    await daemon.engine.tickOnce();
    expect((await app.api.travel.status.query()).offline).toBe(true);

    // A provider call fails at once, without touching the network.
    let fetched = false;
    await expect(
      requestJson({
        url: 'https://tracker.invalid/api',
        service: 'Linear',
        fetch: async () => {
          fetched = true;
          return new Response('{}');
        },
      }),
    ).rejects.toThrow(/You're offline, so Linear wasn't asked/);
    expect(fetched).toBe(false);

    await app.api.ai.send.mutate({ spaceId: space.id, text: 'while flying' });
    expect((await app.api.travel.status.query()).held).toEqual([
      { spaceId: space.id, hold: { reason: 'offline' } },
    ]);
    expect(fake.sessions.size).toBe(0);

    // Back online after two passing checks; the next delivery sends the message.
    net.up = true;
    await daemon.core.travel.connectivity.check();
    await daemon.core.travel.connectivity.check();
    expect(daemon.core.travel.offline()).toBe(false);
    await daemon.core.ai.runtime.releaseHeld();
    for (let i = 0; i < 200 && daemon.core.ai.runtime.isRunning(space.id); i++)
      await new Promise((r) => setTimeout(r, 10));
    expect([...fake.sessions.values()][0]!.received[0]!.text).toBe('while flying');
    expect((await app.api.travel.status.query()).held).toEqual([]);
    expect(daemon.core.events.last(['travel.caught_up'])).toBeDefined();
    await app.close();
  });

  it('checks with the secure request only outside tests', () => {
    expect(probeFromEnv({ VITEST: 'true' })).toBeUndefined();
    expect(probeFromEnv({ STRUKT_CONNECTIVITY: 'off' })).toBeUndefined();
    expect(probeFromEnv({ STRUKT_CONNECTIVITY: 'offline' })).toBeTypeOf('function');
  });
});
