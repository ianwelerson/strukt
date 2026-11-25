import { existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createCore } from '@strukt/core';
import { openDatabase } from '@strukt/db';
import { fileFrozenStore, governorSettings } from './governor';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const fileIn = () => {
  const dir = mkdtempSync(join(tmpdir(), 'strukt-frozen-'));
  dirs.push(dir);
  return join(dir, 'governor-frozen.json');
};

describe('frozen processes on disk', () => {
  it('keeps what is frozen across a restart, private to you, and removes the file when empty', () => {
    const file = fileIn();
    const groups = [{ spaceId: 'spc_a', members: [{ pid: 4321, startMs: 1700 }] }];
    fileFrozenStore(file).save(groups);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    // A new engine reads it with a store of its own.
    expect(fileFrozenStore(file).load()).toEqual(groups);
    fileFrozenStore(file).save([]);
    expect(existsSync(file)).toBe(false);
    expect(fileFrozenStore(file).load()).toEqual([]);
  });

  it('ignores a damaged file and entries that are not frozen groups', () => {
    const file = fileIn();
    writeFileSync(file, '{not json');
    expect(fileFrozenStore(file).load()).toEqual([]);
    writeFileSync(
      file,
      JSON.stringify([
        { spaceId: 'spc_a', members: [{ pid: 1, startMs: 0 }] },
        { spaceId: 'spc_b', members: [{ pid: 'x' }] },
        { spaceId: 'spc_c', members: [{ pid: 77, startMs: 5 }] },
      ]),
    );
    expect(fileFrozenStore(file).load()).toEqual([{ spaceId: 'spc_c', members: [{ pid: 77, startMs: 5 }] }]);
  });
});

describe('heavy terminals settings (ADR 0053)', () => {
  it('reads the mark and its lines from Settings, in shares', () => {
    const core = createCore(openDatabase({ file: ':memory:' }));
    expect(governorSettings(core).terminalWarn).toEqual({ on: true, share: 0.1, tightShare: 0.04 });
    core.settings.set({ key: 'memory.terminalPercent', value: 25 });
    core.settings.set({ key: 'memory.terminalTightPercent', value: 8 });
    core.settings.set({ key: 'memory.terminalWarn', value: false });
    expect(governorSettings(core).terminalWarn).toEqual({ on: false, share: 0.25, tightShare: 0.08 });
  });
});

describe('per-project slot caps', () => {
  it('reads a cap above the app limit as the app limit', () => {
    const core = createCore(openDatabase({ file: ':memory:' }));
    const repo = mkdtempSync(join(tmpdir(), 'strukt-web-'));
    dirs.push(repo);
    const web = core.projects.create({ repoPath: repo, name: 'web' });
    core.settings.set({ key: 'queue.slots.mode', value: 'fixed' });
    core.settings.set({ key: 'queue.slots.fixed', value: 2 });
    core.settings.set({ key: 'queue.slots.perProject', value: 9, scope: { scope: 'project', id: web.id } });
    expect(governorSettings(core).slots.perProject).toEqual({ [web.id]: 2 });
    core.settings.set({ key: 'queue.slots.mode', value: 'auto' });
    core.settings.set({ key: 'queue.slots.ceiling', value: 6 });
    expect(governorSettings(core).slots.perProject).toEqual({ [web.id]: 6 });
  });
});
