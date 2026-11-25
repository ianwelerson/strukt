import { createLogger } from '@strukt/shared';
import { openDatabase } from '@strukt/db';
import { ProviderRegistry } from '@strukt/providers';
import { createFakeProvider, createFakeSmallModel } from '@strukt/providers/testing';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { runDaemon, type RunningDaemon } from './daemon';
import { copyForPreview, lockAgents, previewHomeOf } from './preview';

const dirs: string[] = [];
const running: RunningDaemon[] = [];
afterEach(async () => {
  for (const d of running.splice(0)) await d.stop('asked');
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), 'strukt-preview-'));
  dirs.push(d, previewHomeOf(d));
  return d;
};

describe('dev preview mode (D17.5)', () => {
  it('lock 2: agents and the small model refuse to start', async () => {
    const registry = new ProviderRegistry();
    registry.register(
      { kind: 'agent', id: 'claude', displayName: 'Claude', auth: 'none', tested: true },
      createFakeProvider({ id: 'claude' }),
    );
    const small = createFakeSmallModel();
    registry.register(
      { kind: 'small_model', id: small.id, displayName: 'Small', auth: 'none', tested: true },
      small,
    );
    lockAgents(registry);
    expect(() => registry.get('agent', 'claude').startSession({ cwd: '/tmp', model: 'm' })).toThrow(
      /never starts agents/,
    );
    await expect(registry.get('small_model').complete({ prompt: 'hi' } as never)).rejects.toThrow(
      /never starts agents/,
    );
    expect(registry.list('agent')).toHaveLength(1);
  });

  it('lock 1: a preview daemon runs no engine work and no governor', async () => {
    const home = tmp();
    const daemon = await runDaemon({
      home,
      log: createLogger({ level: 'silent' }),
      preview: true,
      governor: false,
    });
    if (daemon.status !== 'running') throw new Error('expected a daemon');
    running.push(daemon);
    expect(daemon.governor).toBeNull();
    await daemon.engine.tickOnce();
    const steps = Object.keys(daemon.engine.stats().steps);
    expect(steps).toContain('stop check');
    expect(steps).not.toContain('housekeeping');
    expect(steps).not.toContain('deliver held messages');
  });

  it('copies the database, config and editor settings next to the real folder', () => {
    const home = tmp();
    const database = openDatabase({ file: join(home, 'strukt.db') });
    try {
      database.sqlite.exec("create table if not exists probe (x); insert into probe values ('kept')");
      const { to } = copyForPreview(database, home);
      expect(to).toBe(`${home}-preview`);
      expect(existsSync(join(to, 'strukt.db'))).toBe(true);
      const copy = openDatabase({ file: join(to, 'strukt.db') });
      expect(copy.sqlite.prepare('select x from probe').get()).toEqual({ x: 'kept' });
      copy.close();
    } finally {
      database.close();
    }
  });
});
