/**
 * Editor settings and keybindings files against VS Code's scenarios.
 *
 * Ported from VS Code 1.142.0 (commit d956e8a6ac5d904486557eea07e1d6bd62a4d36f), adapted to
 * Strukt's user data store and VS Code import:
 * - src/vs/base/test/common/jsonEdit.test.ts (set, insert and remove a property)
 * - src/vs/platform/configuration/test/common/configurationModels.test.ts (empty content,
 *   `__proto__` keys, language overrides)
 * - src/vs/workbench/services/configuration/test/browser/configurationEditing.test.ts (writing
 *   into an empty, an existing and a broken settings.json)
 * - src/vs/workbench/services/keybinding/test/browser/keybindingEditing.test.ts (adding to
 *   keybindings.json, no duplicates, broken files)
 * - src/vs/workbench/services/keybinding/test/browser/keybindingIO.test.ts (how a key is
 *   written: case, modifier order, `-` separators, invalid entries)
 */
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { checkUserFile, createUserDataStore, parseJsonc, setSettings, withoutManaged } from '../src/userData';
import { applyImport, readVsCodeSetup, type VsCodeSetup } from '../src/vscodeImport';

const tmp = () => mkdtempSync(join(tmpdir(), 'strukt-vscode-parity-'));
const install = vi.fn(async () => ({ installed: [], failed: [] }));

/** A VS Code setup on disk with these files in its user folder. */
function vscodeSetup(files: Record<string, string>): VsCodeSetup {
  const root = tmp();
  const userDir = join(root, 'User');
  mkdirSync(userDir, { recursive: true });
  for (const [name, text] of Object.entries(files)) writeFileSync(join(userDir, name), text);
  return readVsCodeSetup({ userDir, extensionsDir: join(root, 'extensions') });
}

/** Strukt's store with its user files written straight to disk, as you might have left them. */
function storeWith(files: { settings?: string; keybindings?: string }) {
  const root = tmp();
  const store = createUserDataStore(root);
  mkdirSync(store.dir, { recursive: true });
  if (files.settings !== undefined) writeFileSync(join(store.dir, 'settings.json'), files.settings);
  if (files.keybindings !== undefined) writeFileSync(join(store.dir, 'keybindings.json'), files.keybindings);
  return store;
}

const parsed = (text: string) => parseJsonc(text, 'test');

describe('settings.json edits (VS Code jsonEdit)', () => {
  it('sets a property in place', () => {
    expect(setSettings('{\n  "editor.fontSize": 12\n}', { 'editor.fontSize': 14 })).toBe(
      '{\n  "editor.fontSize": 14\n}',
    );
    expect(setSettings('{\n  "files.exclude": "y"\n}', { 'files.exclude': { '**/.git': true } })).toBe(
      '{\n  "files.exclude": {\n    "**/.git": true\n  }\n}',
    );
    expect(setSettings('{\n  "a.b": "b",  "x.y": "y"\n}', { 'a.b': null })).toBe(
      '{\n  "a.b": null,  "x.y": "y"\n}',
    );
  });

  it('inserts a property into an empty, an indented and a filled object', () => {
    expect(setSettings('{}', { 'editor.tabSize': 2 })).toBe('{\n  "editor.tabSize": 2\n}');
    expect(setSettings('{\n}', { 'editor.tabSize': 2 })).toBe('{\n  "editor.tabSize": 2\n}');
    expect(setSettings('  {\n  }', { 'editor.tabSize': 2 })).toBe('  {\n    "editor.tabSize": 2\n  }');
    expect(setSettings('{\n  "x.y": "y"\n}', { 'editor.tabSize': 2 })).toBe(
      '{\n  "x.y": "y",\n  "editor.tabSize": 2\n}',
    );
    expect(setSettings('{\n  "x": {\n    "a": 1,\n    "b": true\n  }\n}\n', { c: 'bar' })).toBe(
      '{\n  "x": {\n    "a": 1,\n    "b": true\n  },\n  "c": "bar"\n}\n',
    );
    expect(setSettings('{\n  "a": [\n    {\n    } \n  ]  \n}', { foo: 'bar' })).toBe(
      '{\n  "a": [\n    {\n    } \n  ],\n  "foo": "bar"\n}',
    );
  });

  it('writes into an empty file and keeps a lone comment', () => {
    expect(parsed(setSettings('', { 'editor.tabSize': 2 }))).toEqual({ 'editor.tabSize': 2 });
    expect(setSettings('//comment', { 'editor.tabSize': 2 })).toBe('{\n  "editor.tabSize": 2\n} //comment');
  });

  it('removes managed settings, keeping the others and the comments', () => {
    expect(withoutManaged('{\n  "workbench.statusBar.visible": true\n}')).toBe('{\n}');
    expect(withoutManaged('{\n  "workbench.statusBar.visible": true, "a.b": []\n}')).toBe(
      '{\n  "a.b": []\n}',
    );
    expect(withoutManaged('{\n  "a.b": "y", "workbench.statusBar.visible": []\n}')).toBe(
      '{\n  "a.b": "y"\n}',
    );
    expect(withoutManaged('{\n  "s": {\n    "x": "y",\n  },\n  "update.mode": "none"\n}')).toBe(
      '{\n  "s": {\n    "x": "y",\n  }\n}',
    );
  });

  it('never gives a frame broken JSON after removing the only property', () => {
    // VS Code gives `{\n}` and `{ // trailing\n}`; the edit library Strukt uses leaves a
    // stray comma, so Strukt writes the rest out again rather than hand a frame broken JSON.
    expect(parsed(withoutManaged('{\n  "workbench.statusBar.visible": true,\n}'))).toEqual({});
    expect(parsed(withoutManaged('{\n  "update.mode": "none" /* x */, // trailing\n}'))).toEqual({});
    const out = withoutManaged(
      '{\n  "workbench.statusBar.visible": true /* x */, // trailing\n  "editor.tabSize": 2\n}',
    );
    expect(parsed(out)).toEqual({ 'editor.tabSize': 2 });
    // When the edit is clean, comments stay.
    expect(withoutManaged('{\n  // mine\n  "editor.tabSize": 2,\n  "update.mode": "none"\n}')).toBe(
      '{\n  // mine\n  "editor.tabSize": 2\n}',
    );
  });
});

describe('settings.json content (VS Code configuration models)', () => {
  it('takes an empty or comment-only settings.json as no settings', () => {
    for (const text of ['', '  \n', '// everything is commented out\n// "editor.tabSize": 2\n', '/* */'])
      expect(() => checkUserFile('settings', text)).not.toThrow();
    const store = storeWith({ settings: '// "editor.fontSize": 20\n' });
    expect(store.settings()).toEqual({});
    store.write('settings', '// "editor.fontSize": 20\n');
    store.setSettings({ 'workbench.colorTheme': 'Default Dark Modern' });
    expect(store.settings()).toEqual({ 'workbench.colorTheme': 'Default Dark Modern' });
    expect(store.read().settings).toContain('// "editor.fontSize": 20');
    expect(store.forFrame().settings).toContain('// "editor.fontSize": 20');
  });

  it('never lets a `__proto__` key reach other objects', () => {
    const setup = vscodeSetup({
      'settings.json': '{ "__proto__": { "editor.fontSize": 100 }, "editor.tabSize": 2 }',
    });
    expect(setup.settings.values).toEqual({ 'editor.tabSize': 2 });
    expect(setup.settings.values['editor.fontSize']).toBeUndefined();
    expect(({} as Record<string, unknown>)['editor.fontSize']).toBeUndefined();
  });

  it('imports language overrides as they are, scrubbed like the rest', () => {
    const setup = vscodeSetup({
      'settings.json': JSON.stringify({
        '[typescript]': { 'editor.defaultFormatter': 'esbenp.prettier-vscode' },
        '[markdown][plaintext]': { 'editor.wordWrap': 'on' },
        '[json]': { 'some.apiKey': 'abc' },
      }),
    });
    expect(setup.settings.values).toEqual({
      '[typescript]': { 'editor.defaultFormatter': 'esbenp.prettier-vscode' },
      '[markdown][plaintext]': { 'editor.wordWrap': 'on' },
    });
    expect(setup.settings.skipped).toEqual([{ key: '[json]', reason: 'secret' }]);
  });

  it('keeps the last of two equal keys, as VS Code reads them', () => {
    const setup = vscodeSetup({ 'settings.json': '{ "editor.tabSize": 2, "editor.tabSize": 4 }' });
    expect(setup.settings.values).toEqual({ 'editor.tabSize': 4 });
  });
});

describe('writing settings (VS Code configuration editing)', () => {
  it('writes one setting into an empty and into an existing file', () => {
    const empty = storeWith({});
    empty.setSettings({ 'editor.tabSize': 2 });
    expect(empty.settings()).toEqual({ 'editor.tabSize': 2 });
    const existing = storeWith({ settings: '{ "my.super.setting": "my.super.value" }' });
    existing.setSettings({ 'editor.tabSize': 2 });
    expect(existing.settings()).toEqual({ 'my.super.setting': 'my.super.value', 'editor.tabSize': 2 });
  });

  it('refuses to write into a broken settings.json instead of replacing it', () => {
    const store = storeWith({ settings: ',,,,,,,,,,,,,,' });
    expect(() => store.setSettings({ 'workbench.colorTheme': 'x' })).toThrow('settings.json');
    expect(readFileSync(join(store.dir, 'settings.json'), 'utf8')).toBe(',,,,,,,,,,,,,,');
  });
});

describe('importing keybindings (VS Code keybinding editing)', () => {
  const vscode = (bindings: unknown[]) => vscodeSetup({ 'keybindings.json': JSON.stringify(bindings) });
  const keybindings = (store: ReturnType<typeof storeWith>) => parsed(store.read().keybindings);

  it('writes into an empty file and an empty list', async () => {
    for (const text of ['', '[]']) {
      const store = storeWith({ keybindings: text });
      await applyImport({ setup: vscode([{ key: 'alt+c', command: 'a' }]), store, install });
      expect(keybindings(store)).toEqual([{ key: 'alt+c', command: 'a' }]);
    }
  });

  it('keeps removals, `when`, `args` and `systemWide` as they are', async () => {
    const list = [
      { key: 'alt+c', command: 'a' },
      { key: 'escape', command: '-a' },
      { key: 'ctrl+k ctrl+f', command: 'type', when: 'editorTextFocus', args: { text: 'theText' } },
      { key: 'ctrl+cmd+a', command: 'b', systemWide: true },
    ];
    const store = storeWith({});
    await applyImport({ setup: vscode(list), store, install });
    expect(keybindings(store)).toEqual(list);
  });

  it('keeps a binding for the same key under another `when`', async () => {
    const store = storeWith({ keybindings: '[{ "key": "alt+c", "command": "a" }]' });
    await applyImport({
      setup: vscode([{ key: 'alt+c', command: 'a', when: 'editorFocus' }]),
      store,
      install,
    });
    expect(keybindings(store)).toHaveLength(2);
  });

  it('adds to your keybindings.json without dropping its comments', async () => {
    const store = storeWith({
      keybindings: '// my keys\n[\n  // theme\n  { "key": "shift+c", "command": "b" }\n]\n',
    });
    await applyImport({ setup: vscode([{ key: 'alt+c', command: 'a' }]), store, install });
    const text = store.read().keybindings;
    expect(text).toContain('// my keys');
    expect(text).toContain('// theme');
    expect(parsed(text)).toEqual([
      { key: 'shift+c', command: 'b' },
      { key: 'alt+c', command: 'a' },
    ]);
  });

  it('does not add a binding twice when VS Code wrote its key differently', async () => {
    const store = storeWith({ keybindings: '[{ "key": "cmd+shift+p", "command": "a" }]' });
    await applyImport({
      setup: vscode([
        { key: 'Shift+Cmd+P', command: 'a' },
        { key: ' cmd-shift-p ', command: 'a' },
        { key: 'meta+shift+p', command: 'a' },
        { key: 'ctrl+k  ctrl+f', command: 'b' },
        { key: 'Ctrl+K Ctrl+F', command: 'b' },
        { key: 'cmd+-', command: 'zoom' },
        { key: 'cmd+=', command: 'zoom' },
      ]),
      store,
      install,
    });
    expect(keybindings(store)).toEqual([
      { key: 'cmd+shift+p', command: 'a' },
      { key: 'ctrl+k  ctrl+f', command: 'b' },
      { key: 'cmd+-', command: 'zoom' },
      { key: 'cmd+=', command: 'zoom' },
    ]);
  });

  it('refuses to import into a broken keybindings.json and leaves it alone', async () => {
    for (const text of [',,,,,,,,,,,,,,', '[{"key": }]', '{"key": "alt+c", "command": "hello"}']) {
      const store = storeWith({ keybindings: text });
      await expect(
        applyImport({ setup: vscode([{ key: 'alt+c', command: 'a' }]), store, install }),
      ).rejects.toThrow('keybindings.json');
      expect(store.read().keybindings).toBe(text);
    }
  });

  it('skips bindings with no key or no command (issue #10452)', () => {
    const setup = vscodeSetup({
      'keybindings.json': JSON.stringify([
        { key: 'ctrl+k ctrl+f', command: ['firstcommand', 'seccondcommand'] },
        { key: [], command: 'firstcommand' },
        { key: '', command: 'firstcommand' },
        { key: '   ', command: 'firstcommand' },
        { key: 'ctrl+k ctrl+f', command: 'firstcommand', when: [] },
      ]),
    });
    expect(setup.keybindings).toEqual([{ key: 'ctrl+k ctrl+f', command: 'firstcommand', when: [] }]);
  });
});
