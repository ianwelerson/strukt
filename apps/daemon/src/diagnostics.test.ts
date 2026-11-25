import { createDaemonClient } from '@strukt/api';
import { createLogger } from '@strukt/shared';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Writable } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import { runDaemon, type RunningDaemon } from './daemon';

const running: RunningDaemon[] = [];
/** The sample is taken a minute ahead, so the window ends later than now. */
const later = () => new Date(Date.now() + 2 * 3_600_000).toISOString();
const dirs: string[] = [];
const SECRET = 'sk-ant-api03-diagnosticsZZZZZZZZZZZZZZZZZZZ'; // strukt:allow-secret

afterEach(async () => {
  for (const d of running.splice(0)) await d.stop('asked');
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

async function start() {
  const home = mkdtempSync(join(tmpdir(), 'strukt-diag-'));
  dirs.push(home);
  const daemon = await runDaemon({
    home,
    // Writes nowhere, but every line still reaches the recorder's tap.
    log: createLogger({ level: 'warn', stream: new Writable({ write: (_c, _e, cb) => cb() }) }),
    governor: false,
    config: (c) => ({ ...c, engine: { ...c.engine, tickMs: 50 } }),
  });
  if (daemon.status !== 'running') throw new Error('expected a fresh daemon');
  running.push(daemon);
  const client = createDaemonClient({ socketPath: daemon.info.socket, token: daemon.info.token });
  return { home, daemon, client };
}

describe('local diagnostics in the engine', () => {
  it('is off by default and writes nothing', async () => {
    const { home, client } = await start();
    const st = await client.api.diagnostics.status.query();
    expect(st.recording).toBe(false);
    expect(st.size.bytes).toBe(0);
    expect(existsSync(join(home, 'diagnostics'))).toBe(false);
    await client.close();
  });

  it('records procedures, the window and its own warnings, then sums them up and exports them', async () => {
    const { home, daemon, client } = await start();
    const st = await client.api.diagnostics.start.mutate();
    expect(st.recording).toBe(true);
    expect(existsSync(join(home, 'diagnostics', '.claude', 'skills', 'strukt-diagnostics', 'SKILL.md'))).toBe(
      true,
    );
    await client.api.spaces.list.query({});
    await client.api.projects.list.query();
    expect(
      await client.api.diagnostics.report.mutate({
        longTasks: { count: 1, totalMs: 80, maxMs: 80 },
        frames: { stalls: 0, maxMs: 0 },
        dom: { nodes: 1500 },
        listeners: 120,
        switches: [{ kind: 'switch', count: 2, p50: 20, p95: 30, max: 31 }],
        ipc: [{ path: 'spaces.list', errors: 0, count: 3, p50: 3, p95: 5, max: 6 }],
      }),
    ).toEqual({ recording: true });
    // Text never gets in: the window's report takes numbers and fixed names only.
    await expect(
      client.api.diagnostics.report.mutate({
        longTasks: { count: 0, totalMs: 0, maxMs: 0 },
        frames: { stalls: 0, maxMs: 0 },
        dom: { nodes: 1 },
        switches: [],
        ipc: [{ path: `token=${SECRET}`, errors: 0, count: 1, p50: 1, p95: 1, max: 1 }],
      }),
    ).rejects.toThrow();
    daemon.boot.log.warn({ part: 'mcp', apiKey: SECRET }, `server failed with ${SECRET}`);
    daemon.diagnostics.tick(Date.now() + 61_000);
    const status = await client.api.diagnostics.status.query();
    expect(status.samples).toBe(1);
    expect(status.size.bytes).toBeGreaterThan(0);

    const summary = (await client.api.diagnostics.summary.query({ since: '1h', until: later() })) as {
      summary: { samples: number; procedures: { name: string }[]; window: { latest: { domNodes: number } } };
      markdown: string;
    };
    expect(summary.summary.samples).toBe(1);
    expect(summary.summary.procedures.map((p) => p.name)).toEqual(
      expect.arrayContaining(['spaces.list', 'projects.list']),
    );
    expect(summary.summary.window.latest.domNodes).toBe(1500);
    expect(summary.markdown).toContain('# Strukt diagnostics');

    const exported = (await client.api.diagnostics.export.query({ since: '1h', until: later() })) as {
      samples: unknown[];
      logs: { level: string; count: number; example: { msg: string; path?: string; code?: string } }[];
    };
    expect(exported.samples).toHaveLength(1);
    expect(
      exported.logs.find((l) => l.level === 'warn' && l.example.msg.startsWith('server failed'))?.example.msg,
    ).toContain('server failed with [redacted]');
    // The report the engine turned down left a line with its path and code, nothing of its input.
    expect(exported.logs.find((l) => l.example.msg === 'procedure failed')?.example).toMatchObject({
      path: 'diagnostics.report',
      code: 'BAD_REQUEST',
    });
    expect(JSON.stringify(exported)).not.toContain(SECRET);
    const files = readdirSync(join(home, 'diagnostics', 'samples'));
    const text = files.map((f) => readFileSync(join(home, 'diagnostics', 'samples', f), 'utf8')).join('');
    expect(text).not.toContain(SECRET);

    expect((await client.api.diagnostics.stop.mutate()).recording).toBe(false);
    await client.close();
  });

  it('refuses a since it cannot read', async () => {
    const { client } = await start();
    await expect(client.api.diagnostics.summary.query({ since: 'yesterday-ish' })).rejects.toThrow(
      /Give a time/,
    );
    await client.close();
  });
});
