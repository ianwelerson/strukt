import { createUserDataStore, DEFAULT_LOOK, type RehSupervisor } from '@strukt/editor';
import { createLogger } from '@strukt/shared';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createEditorControl } from './editor';

const log = createLogger({ level: 'silent' });

function fakeEditor(
  install: (ids: string[]) => Promise<{ installed: string[]; failed: { id: string; reason: string }[] }>,
) {
  const calls: string[] = [];
  const editor = {
    start: async () => {
      calls.push('start');
      return {
        port: 1,
        remoteAuthority: '127.0.0.1:1',
        connectionToken: 't',
        commit: 'c',
        pid: 1,
        generation: 1,
      };
    },
    stop: async () => {},
    connection: () => null,
    touch: () => {},
    prepare: async () => {},
    installExtensions: async (ids: string[]) => {
      calls.push(`install ${ids.join(',')}`);
      return install(ids);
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
  } satisfies RehSupervisor;
  return { editor, calls };
}

const all = async (ids: string[]) => ({ installed: ids, failed: [] });

describe('the default editor look', () => {
  it('installs One Dark Pro Night Flat and vscode-icons before the first editor, once', async () => {
    const root = mkdtempSync(join(tmpdir(), 'strukt-look-'));
    const { editor, calls } = fakeEditor(all);
    const control = createEditorControl({ editor, root, log });
    await control.start();
    await control.start();
    expect(calls).toEqual([
      `install ${DEFAULT_LOOK.themeExtension},${DEFAULT_LOOK.iconExtension}`,
      'start',
      'start',
    ]);
    expect(createUserDataStore(root).settings()).toEqual({
      'workbench.colorTheme': 'One Dark Pro Night Flat',
      'workbench.iconTheme': 'vscode-icons',
    });
  });

  it('keeps a theme you imported or chose', async () => {
    const root = mkdtempSync(join(tmpdir(), 'strukt-look-'));
    createUserDataStore(root).setSettings({ 'workbench.colorTheme': 'Solarized Light' });
    const { editor, calls } = fakeEditor(all);
    await createEditorControl({ editor, root, log }).start();
    expect(calls).toEqual(['start']);
    expect(createUserDataStore(root).settings()['workbench.colorTheme']).toBe('Solarized Light');
  });

  it('opens without it when Open VSX is away, and tries again next time', async () => {
    const root = mkdtempSync(join(tmpdir(), 'strukt-look-'));
    let online = false;
    const { editor, calls } = fakeEditor(async (ids) =>
      online
        ? { installed: ids, failed: [] }
        : { installed: [], failed: ids.map((id) => ({ id, reason: "Didn't install." })) },
    );
    const control = createEditorControl({ editor, root, log });
    await control.start();
    expect(createUserDataStore(root).settings()).toEqual({});
    online = true;
    await control.start();
    expect(calls.filter((c) => c.startsWith('install'))).toHaveLength(2);
    expect(createUserDataStore(root).settings()['workbench.colorTheme']).toBe('One Dark Pro Night Flat');
  });

  it("doesn't hold the first editor forever", async () => {
    const root = mkdtempSync(join(tmpdir(), 'strukt-look-'));
    const { editor, calls } = fakeEditor(() => new Promise(() => {}));
    const control = createEditorControl({ editor, root, log, defaultLookWaitMs: 20 });
    await control.start();
    expect(calls).toContain('start');
    expect(control.status().install).toEqual({ phase: 'installing', percent: null });
  });

  it('can be turned off', async () => {
    const root = mkdtempSync(join(tmpdir(), 'strukt-look-'));
    const { editor, calls } = fakeEditor(all);
    await createEditorControl({ editor, root, log, defaultLook: false }).start();
    expect(calls).toEqual(['start']);
  });
});

describe('extensions from an import', () => {
  it('install in the background, one at a time, and resume after a restart', async () => {
    const root = mkdtempSync(join(tmpdir(), 'strukt-queue-'));
    let release!: () => void;
    const requirement = new Promise<void>((r) => (release = r));
    const { editor, calls } = fakeEditor(async (ids) => {
      await requirement;
      return { installed: ids, failed: [] };
    });
    // A queue left by an engine that stopped halfway.
    writeFileSync(join(root, 'pending-extensions.json'), JSON.stringify(['a.one', 'b.two']));
    const control = createEditorControl({ editor, root, log, defaultLook: false });
    await new Promise((r) => setTimeout(r, 10));
    expect(control.status().extensions).toEqual({ total: 2, done: 0, current: 'a.one' });
    release();
    for (let i = 0; i < 50 && control.status().extensions; i++) await new Promise((r) => setTimeout(r, 5));
    expect(calls.filter((c) => c.startsWith('install'))).toEqual(['install a.one', 'install b.two']);
    expect(control.status().extensions ?? null).toBeNull();
    expect(JSON.parse(readFileSync(join(root, 'pending-extensions.json'), 'utf8'))).toEqual([]);
  });
});
