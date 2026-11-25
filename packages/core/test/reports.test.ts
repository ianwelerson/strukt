import { openDatabase, spaces, eq, type Database } from '@strukt/db';
import { clonefile } from '@strukt/native-darwin';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createCore, measureWithFs, readLogs, type Core } from '../src';

let tmp: string;
let database: Database;
let core: Core;

beforeEach(async () => {
  tmp = await mkdtemp(path.join(os.tmpdir(), 'strukt-reports-'));
  database = openDatabase({ file: ':memory:' });
});
afterEach(async () => {
  await core?.shutdown();
  database.close();
  await rm(tmp, { recursive: true, force: true });
});

describe('disk', () => {
  // APFS clones (and the shared sizes they give) exist only on macOS.
  it.runIf(process.platform === 'darwin')(
    'measures each space folder, shows APFS clones as shared and finds unused spaces',
    async () => {
      const main = path.join(tmp, 'main');
      await mkdir(path.join(main, 'node_modules'), { recursive: true });
      await writeFile(path.join(main, 'node_modules/big.bin'), Buffer.alloc(2 * 1024 * 1024, 1));
      await writeFile(path.join(main, 'db.sqlite'), 'x');
      const folder = path.join(tmp, 'space-a');
      if (process.platform === 'darwin') clonefile(main, folder);
      else await mkdir(folder);
      await writeFile(path.join(folder, 'own.txt'), Buffer.alloc(64 * 1024, 2));

      core = createCore(database, {
        disk: { own: () => [{ label: 'Database', path: path.join(main, 'db.sqlite') }] },
      });
      const project = core.projects.create({ repoPath: main, name: 'web' });
      const space = core.spaces.create({
        projectId: project.id,
        title: 'A',
        branch: 'a',
        base: 'main',
        worktreePath: folder,
      });
      core.spaces.setStatus(space.id, 'paused');
      database.db
        .update(spaces)
        .set({ updatedAt: Date.now() - 8 * 864e5 })
        .where(eq(spaces.id, space.id))
        .run();

      expect(core.disk.report()).toMatchObject({ at: null, measuring: true });
      const report = await core.disk.measure();
      const a = report.spaces[0]!;
      expect(a).toMatchObject({ spaceId: space.id, unused: true, files: 3 });
      if (process.platform === 'darwin' && report.clonesKnown) {
        expect(a.shared).toBeGreaterThanOrEqual(2 * 1024 * 1024);
        expect(a.own).toBeLessThan(1024 * 1024);
      }
      expect(report.strukt).toEqual([expect.objectContaining({ label: 'Database', files: 1 })]);
      expect(report.total.allocated).toBe(a.allocated + report.strukt[0]!.allocated);
      expect(core.disk.report().measuring).toBe(false);
    },
  );

  it('measures without the native addon too', async () => {
    await writeFile(path.join(tmp, 'f'), 'hello');
    expect(await measureWithFs(tmp)).toMatchObject({ files: 1, logical: 5, privateKnown: false });
    expect(await measureWithFs(path.join(tmp, 'f'))).toMatchObject({ files: 1, logical: 5 });
  });
});

describe('logs', () => {
  it('reads the daemon log newest first, by level and text, with secrets removed', async () => {
    const file = path.join(tmp, 'daemon.log');
    const line = (level: number, msg: string, extra: Record<string, unknown> = {}) =>
      JSON.stringify({ level, time: 1_700_000_000_000 + level, msg, ...extra });
    await writeFile(
      file,
      [
        line(20, 'tick'),
        line(30, 'daemon started', { part: 'engine' }),
        line(40, 'could not reach GitHub', {
          part: 'housekeeping',
          url: 'https://api.github.com/x?token=abc',
        }),
        line(50, 'failed with key sk-ant-api03-abcdefghijklmnop', { apiKey: 'secret' }),
        'not json',
      ].join('\n'),
    );
    const all = await readLogs(file);
    expect(all.lines.map((l) => l.level)).toEqual(['info', 'error', 'warn', 'info']);
    const text = JSON.stringify(all);
    expect(text).not.toContain('sk-ant-api03');
    expect(text).not.toContain('token=abc');
    expect(text).not.toContain('"secret"');
    expect((await readLogs(file, { level: 'warn' })).lines).toHaveLength(2);
    expect((await readLogs(file, { text: 'github' })).lines.map((l) => l.part)).toEqual(['housekeeping']);
    expect((await readLogs(path.join(tmp, 'missing.log'))).lines).toEqual([]);
  });
});

describe('runs', () => {
  it('lists setup and check runs from the event log', () => {
    core = createCore(database);
    const project = core.projects.create({ repoPath: tmp, name: 'web' });
    const space = core.spaces.create({ projectId: project.id, title: 'A', branch: 'a', base: 'main' });
    const ev = (type: string, data: Record<string, string | boolean>) =>
      core.events.append({ type, subjectType: 'space', subjectId: space.id, data });
    ev('space.status_changed', { from: 'new', to: 'setting_up' });
    ev('space.setup_step', { step: 'worktree' });
    ev('space.setup_step', { step: 'setup', detail: 'pnpm install' });
    ev('space.status_changed', { from: 'setting_up', to: 'blocked', reason: 'setup_failed' });
    ev('space.status_changed', { from: 'blocked', to: 'setting_up' });
    ev('space.ready', {});
    ev('space.checks_recorded', { sha: 'a'.repeat(40), passed: true, summary: 'pnpm test' });

    const runs = core.runs.list({ spaceId: space.id });
    expect(runs.map((r) => [r.kind, r.outcome, r.summary])).toEqual([
      ['checks', 'passed', 'pnpm test'],
      ['setup', 'passed', 'Set up again after a failure'],
      ['setup', 'failed', 'Set up a new space'],
    ]);
    expect(runs[2]!.steps.map((s) => s.text)).toEqual([
      'Made the folder and branch',
      'Ran the setup command: pnpm install',
      'Setup failed',
    ]);
  });
});
