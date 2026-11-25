/**
 * Integration failures don't shake the engine (brief 9): a real stdio MCP server killed from
 * outside, and an API source that fails mid-run (5xx, then a timeout), while the engine keeps
 * ticking, answers its API, refreshes the other sources, and starts a space's session without
 * the dead server. Then dashboard refreshes under memory pressure from a building space, with
 * the governor's simulator: they stop while memory is critical and come back once it frees.
 */
import { createDaemonClient } from '@strukt/api';
import { createDashboards, memorySpecSource, type McpCaller } from '@strukt/core';
import { createGovernor, DEFAULT_SLOTS, DEFAULT_THRESHOLDS, MB, SELF, Simulation } from '@strukt/governor';
import { fakeApi, fakeResolver } from '@strukt/provider-mcp/testing';
import { memorySecretStore, ProviderRegistry } from '@strukt/providers';
import { createFakeProvider } from '@strukt/providers/testing';
import { openDatabase } from '@strukt/db';
import { createLogger } from '@strukt/shared';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { runDaemon, type RunningDaemon } from './daemon';
import { createEngine } from './engine/loop';
import { governorSteps } from './governor';

const log = createLogger({ level: 'silent' });
const dirs: string[] = [];
let daemon: RunningDaemon | undefined;
afterEach(async () => {
  vi.useRealTimers();
  await daemon?.stop('asked');
  daemon = undefined;
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const temp = () => {
  const dir = mkdtempSync(join(tmpdir(), 'strukt-dmn-integrations-'));
  dirs.push(dir);
  return dir;
};

const SERVER = resolve(
  import.meta.dirname,
  '../../../packages/provider-mcp/test/fixtures/lifecycle-stdio.mjs',
);

const SPEC = {
  version: 1,
  id: 'stats',
  title: 'Stats',
  sources: {
    days: { server: 'stats', tool: 'fetch', read: { from: 'structured', path: '$.days' } },
  },
  widgets: [
    {
      id: 'sent',
      type: 'stat',
      x: 0,
      y: 0,
      w: 4,
      h: 1,
      data: { source: 'days', reduce: { op: 'sum', field: 'sent' } },
      props: { label: 'Sent' },
    },
  ],
};

describe('integration failures and the engine', () => {
  it('keeps running when an MCP server is killed and an API source fails mid-run', async () => {
    let mode: 'ok' | 'down' | 'slow' = 'ok';
    const api = fakeApi({
      '/v1/stats': () =>
        mode === 'ok'
          ? { body: { days: [{ sent: 120 }, { sent: 80 }] } }
          : mode === 'down'
            ? { status: 503, body: 'Service Unavailable' }
            : { delayMs: 60_000, body: {} },
    });
    const fake = createFakeProvider({ id: 'claude', capabilities: { mcp: true } });
    const started = await runDaemon({
      home: temp(),
      log,
      providers: new ProviderRegistry().register(
        { kind: 'agent', id: 'claude', displayName: 'Fake', auth: 'none', tested: true },
        fake,
      ),
      secrets: memorySecretStore(),
      agentSandbox: false,
      governor: false,
      mcpApi: { resolve: fakeResolver({ 'api.example.com': '93.184.216.34' }), send: api.send },
      dashboardSpecs: memorySpecSource([{ projectId: null, spec: SPEC }]),
    });
    if (started.status !== 'running') throw new Error('expected a fresh daemon');
    daemon = started;
    const app = createDaemonClient({ socketPath: daemon.info.socket, token: daemon.info.token });
    try {
      // A real stdio server, marked so this test finds its own process.
      const marker = `strukt-test-${randomUUID()}`;
      await app.api.mcp.add.mutate({
        id: 'life',
        displayName: 'Lifecycle',
        config: { transport: 'stdio', command: process.execPath, args: [SERVER, marker] },
        confirmed: true,
      });
      await app.api.mcp.add.mutate({
        id: 'stats',
        displayName: 'Stats',
        config: { transport: 'api', url: 'https://api.example.com/v1/stats' },
        confirmed: true,
      });
      expect((await daemon.mcp.call('life', 'ping', {})).text).toBe('pong');
      await app.api.dashboards.approve.mutate({ dashboardId: 'stats' });
      const sent = async () =>
        (await app.api.dashboards.refresh.mutate({ dashboardId: 'stats' })).results.sent!;
      expect((await sent()).rows[0]?.value).toBe(200);

      // Kill the server from outside, as a crash or the OS would.
      const pid = Number(execFileSync('pgrep', ['-f', marker], { encoding: 'utf8' }).trim().split('\n')[0]);
      process.kill(pid, 'SIGKILL');
      await expect(daemon.mcp.call('life', 'ping', {})).rejects.toThrow();
      const life = (await app.api.mcp.list.query()).find((s) => s.id === 'life')!;
      expect(life.status).not.toBe('connected');

      // The API source fails: 503, then a timeout. The widget says why and keeps the last rows.
      mode = 'down';
      expect(await sent()).toMatchObject({
        rows: [{ value: 200 }],
        stale: true,
        problem: { kind: 'unavailable', reason: 'Stats isn’t answering.', fix: 'refresh' },
      });
      mode = 'slow';
      expect(await sent()).toMatchObject({
        rows: [{ value: 200 }],
        problem: { kind: 'timeout', reason: 'Stats took too long to answer.' },
      });

      // The engine is up the whole time: it ticks, answers, and starts a space without the dead server.
      const ticks = daemon.engine.stats().ticks;
      await new Promise((r) => setTimeout(r, 1200));
      expect(daemon.engine.stats().ticks).toBeGreaterThan(ticks);
      expect(await app.api.health.query()).toMatchObject({ ok: true });
      const folder = temp();
      const project = daemon.core.projects.create({ repoPath: folder, name: 'web' });
      const space = daemon.core.spaces.create({
        projectId: project.id,
        title: 'T',
        branch: 'b',
        base: 'main',
        worktreePath: folder,
      });
      await app.api.ai.send.mutate({ spaceId: space.id, text: 'hello' });
      expect(Object.keys(fake.started.at(-1)?.mcpServers ?? {})).not.toContain('life');

      // Both come back: the API answers again, and a check reconnects the server.
      mode = 'ok';
      expect((await sent()).rows[0]?.value).toBe(200);
      await app.api.mcp.check.mutate({ id: 'life' });
      expect((await daemon.mcp.call('life', 'ping', {})).text).toBe('pong');
    } finally {
      await app.close();
    }
  }, 60_000);
});

describe('dashboard refreshes while a space builds', () => {
  it('stop while the build pushes memory to critical, and come back once it frees', async () => {
    vi.useFakeTimers({ now: new Date('2026-11-08T09:00:00Z') });
    // A 16 GB Mac: one space builds (2 GB) while another app grabs a quarter of memory for four
    // minutes, which takes the Mac to critical. The build is paused, then resumes and finishes.
    const sim = new Simulation({
      totalBytes: 16 * 1024 * MB,
      otherShare: 0.5,
      otherSpike: (at) => (at >= 3 * 60_000 && at < 7 * 60_000 ? 0.25 : 0),
    });
    const t0 = Date.now();
    const gov = createGovernor({
      memory: () => sim.memory(),
      processes: sim.procs,
      selfPid: SELF,
      signal: (pid, s) => sim.procs.signal(pid, s),
      emit: () => {},
      settings: () => ({
        thresholds: DEFAULT_THRESHOLDS,
        slots: DEFAULT_SLOTS,
        queuePaused: false,
        keepAwake: false,
      }),
      spaces: () => sim.spaces,
      turns: () => [],
      interrupt: () => {},
      startQueued: (a) => sim.startQueued(a),
    });
    const database = openDatabase({ file: ':memory:' });
    const calls: { at: number; level: string }[] = [];
    const mcp: McpCaller = {
      server: () => ({ key: 'ci', displayName: 'CI', enabled: true }),
      listTools: async () => [{ name: 'runs', annotations: { readOnlyHint: true } }],
      callTool: async () => {
        calls.push({ at: Math.round((Date.now() - t0) / 1000), level: gov.level() });
        return { text: JSON.stringify({ runs: [{ id: 1 }] }) };
      },
    };
    const dashboards = createDashboards({
      database,
      specs: memorySpecSource([
        {
          projectId: null,
          spec: {
            version: 1,
            id: 'ci',
            title: 'CI',
            refresh: '1m',
            sources: { runs: { server: 'ci', tool: 'runs', read: { from: 'text-json', path: '$.runs' } } },
            widgets: [
              {
                id: 'n',
                type: 'stat',
                x: 0,
                y: 0,
                w: 3,
                h: 1,
                data: { source: 'runs', reduce: 'count' },
                props: { label: 'Runs' },
              },
            ],
          },
        },
      ]),
      mcp,
      memoryLevel: () => gov.level(),
    });
    await dashboards.approve({ dashboardId: 'ci' });
    const engine = createEngine({
      log,
      steps: [
        { name: 'simulated Mac', run: ({ now }) => sim.advance(now - t0 - sim.now) },
        ...governorSteps(gov),
        { name: 'dashboards', run: () => dashboards.tick(Date.now()) },
      ],
    });
    sim.enqueue({
      title: 'build',
      projectId: 'web',
      setupMs: 60_000,
      peakBytes: 2 * 1024 * MB,
      rampMs: 60_000,
      workMs: 5 * 60_000,
      manual: true,
    });
    engine.start();
    await vi.advanceTimersByTimeAsync(15 * 60_000);
    await engine.stop();
    database.close();

    // Refreshes ran before the build, none while memory was critical or worse, and after.
    expect(calls.filter((c) => c.level === 'critical' || c.level === 'emergency')).toEqual([]);
    expect(calls.some((c) => c.at < 180)).toBe(true);
    expect(calls.some((c) => c.at > 7 * 60)).toBe(true);
    expect(calls.some((c) => c.at > 3 * 60 && c.at < 7 * 60)).toBe(false);
    expect(sim.finished).toBe(true);
    // The build did push memory to critical (else this proves nothing).
    expect(sim.lowestFree).toBeLessThan(DEFAULT_THRESHOLDS.criticalBelow);
    // Never more than one a minute.
    for (let i = 1; i < calls.length; i++) expect(calls[i]!.at - calls[i - 1]!.at).toBeGreaterThanOrEqual(59);
  });
});
