import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { parseInstallOutput } from '../src/supervisor';
import { createUserDataStore, parseJsonc, withoutManaged } from '../src/userData';
import {
  applyImport,
  defaultVsCodePaths,
  previewImport,
  readVsCodeExtensions,
  readVsCodeSetup,
  scrubSettings,
  type LookupExtension,
} from '../src/vscodeImport';
import {
  parseUserData,
  parseUserFileMessage,
  parseUserSnippetMessage,
  USER_SNIPPET_MESSAGE,
} from '../src/workbench';

const fixture = fileURLToPath(new URL('./fixtures/vscode', import.meta.url));
const paths = { userDir: join(fixture, 'User'), extensionsDir: join(fixture, 'extensions') };
const tmp = () => mkdtempSync(join(tmpdir(), 'strukt-import-'));

const lookup: LookupExtension = async (id) =>
  id.includes('missing') ? { found: false } : { found: true, version: '1.0.0', name: `Name of ${id}` };

describe('reading a VS Code setup', () => {
  it('finds VS Code where it lives on a Mac', () => {
    expect(defaultVsCodePaths('/Users/me')).toEqual({
      userDir: '/Users/me/Library/Application Support/Code/User',
      extensionsDir: '/Users/me/.vscode/extensions',
    });
  });

  it('reads settings with comments, keybindings, snippets and extensions', () => {
    const setup = readVsCodeSetup(paths);
    expect(setup.found).toBe(true);
    expect(setup.settings.values).toEqual({
      'editor.fontFamily': 'JetBrainsMonoNL Nerd Font',
      'editor.fontSize': 13,
      'editor.formatOnSave': true,
      'workbench.colorTheme': 'One Dark Pro Night Flat',
      'files.exclude': { '**/.turbo': true },
    });
    expect(setup.keybindings).toHaveLength(2);
    expect(Object.keys(setup.snippets)).toEqual(['typescript.json']);
    expect(setup.extensions.map((e) => e.id)).toEqual([
      'dbaeumer.vscode-eslint',
      'esbenp.prettier-vscode',
      'some.missing-extension',
    ]);
    expect(setup.unreadable).toEqual([]);
  });

  it('never takes anything that looks like a secret, and never reports its value', () => {
    const setup = readVsCodeSetup(paths);
    expect(setup.settings.skipped).toEqual([
      { key: 'workbench.statusBar.visible', reason: 'managed' },
      { key: 'someTool.apiKey', reason: 'secret' },
      { key: 'anotherTool.server', reason: 'secret' },
      { key: 'http.proxy', reason: 'secret' },
      { key: 'terminal.integrated.env.osx', reason: 'secret' },
    ]);
    expect(JSON.stringify(setup)).not.toContain('fake-password');
    expect(JSON.stringify(setup)).not.toContain('fake-key-value');
  });

  it.each([
    ['github.token', 'x'],
    ['x.value', 'ghp_' + 'a'.repeat(36)],
    ['x.value', 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig'],
    ['x.header', 'Bearer abc'],
    ['x.nested', { list: [{ password: 'p' }] }],
  ])('drops %s', (key, value) => {
    expect(scrubSettings({ [key]: value }).values).toEqual({});
  });

  it.each([
    ['editor.fontFamily', "'JetBrains Mono', monospace"],
    ['terminal.integrated.cwd', '/opt/homebrew/bin/some-long-folder-name-here'],
    ['workbench.colorCustomizations', { 'editor.background': '#1e1e1e' }],
    ['editor.rulers', [80, 100]],
  ])('keeps %s', (key, value) => {
    expect(scrubSettings({ [key]: value }).values).toEqual({ [key]: value });
  });

  it('reads extension folder names when there is no extensions.json', () => {
    const dir = tmp();
    for (const name of [
      'eamodio.gitlens-19.5.0',
      'ms-python.python-2026.1.0-darwin-arm64',
      '.obsolete',
      'junk',
    ])
      mkdirSync(join(dir, name));
    expect(readVsCodeExtensions(dir)).toEqual([
      { id: 'eamodio.gitlens', version: '19.5.0' },
      { id: 'ms-python.python', version: '2026.1.0' },
    ]);
  });

  it('reports nothing found when VS Code is not installed', () => {
    const setup = readVsCodeSetup({ userDir: join(tmp(), 'nope'), extensionsDir: join(tmp(), 'nope') });
    expect(setup.found).toBe(false);
    expect(setup.extensions).toEqual([]);
  });

  it('reports a broken file instead of failing', () => {
    const dir = tmp();
    writeFileSync(join(dir, 'settings.json'), '{ "a": ');
    const setup = readVsCodeSetup({ userDir: dir, extensionsDir: dir });
    expect(setup.unreadable).toEqual(['settings.json']);
    expect(setup.settings.values).toEqual({});
  });
});

describe('the preview', () => {
  it('says which extensions are on Open VSX before anything is applied', async () => {
    const preview = await previewImport({
      setup: readVsCodeSetup(paths),
      lookup,
      installed: ['dbaeumer.vscode-eslint'],
    });
    expect(preview.settings).toMatchObject({ count: 5 });
    expect(preview.keybindings.count).toBe(2);
    expect(preview.snippets.files).toEqual(['typescript.json']);
    expect(preview.theme).toBe('One Dark Pro Night Flat');
    expect(preview.extensions).toEqual([
      {
        id: 'dbaeumer.vscode-eslint',
        name: 'Name of dbaeumer.vscode-eslint',
        version: '3.0.34',
        onOpenVsx: true,
        installed: true,
      },
      expect.objectContaining({ id: 'esbenp.prettier-vscode', onOpenVsx: true, installed: false }),
      expect.objectContaining({ id: 'some.missing-extension', onOpenVsx: false }),
    ]);
  });

  it('says when Open VSX could not be reached', async () => {
    const preview = await previewImport({ setup: readVsCodeSetup(paths), lookup: async () => null });
    expect(preview.extensions.every((e) => e.onOpenVsx === null)).toBe(true);
  });
});

describe('applying an import', () => {
  it('writes settings, keybindings and snippets for every space and installs the extensions', async () => {
    const store = createUserDataStore(tmp());
    store.write('settings', '{\n  // mine\n  "editor.fontSize": 15,\n  "editor.tabSize": 4\n}\n');
    store.write('keybindings', '[{ "key": "cmd+k cmd+t", "command": "workbench.action.selectTheme" }]');
    const install = vi.fn(async (ids: string[]) => ({ installed: ids, failed: [] }));
    const result = await applyImport({
      setup: readVsCodeSetup(paths),
      store,
      choice: { extensions: ['dbaeumer.vscode-eslint', 'ESBENP.prettier-vscode', 'evil.not-in-vscode'] },
      install,
      onOpenVsx: 2,
      now: 1,
    });
    // Only extensions VS Code had are installed.
    expect(install).toHaveBeenCalledWith(['dbaeumer.vscode-eslint', 'esbenp.prettier-vscode']);
    expect(result).toEqual({
      settings: 5,
      keybindings: 2,
      snippets: 1,
      installed: ['dbaeumer.vscode-eslint', 'esbenp.prettier-vscode'],
      failed: [],
    });
    const data = store.read();
    // VS Code's values win; Strukt-only settings and comments stay.
    expect(data.settings).toContain('// mine');
    expect(parseJsonc(data.settings, 's')).toMatchObject({
      'editor.fontSize': 13,
      'editor.tabSize': 4,
      'editor.fontFamily': 'JetBrainsMonoNL Nerd Font',
    });
    expect(data.settings).not.toContain('fake');
    // The same binding is not added twice.
    expect(parseJsonc(data.keybindings, 'k')).toHaveLength(2);
    expect(Object.keys(data.snippets)).toEqual(['typescript.json']);
    expect(store.lastImport()).toEqual({
      at: 1,
      settings: 5,
      keybindings: 2,
      snippets: 1,
      extensions: { total: 3, onOpenVsx: 2, installed: 2 },
    });
  });

  it('applies only what you chose', async () => {
    const store = createUserDataStore(tmp());
    const install = vi.fn();
    const result = await applyImport({
      setup: readVsCodeSetup(paths),
      store,
      choice: { settings: false, keybindings: false, snippets: false, extensions: [] },
      install,
    });
    expect(install).not.toHaveBeenCalled();
    expect(result).toMatchObject({ settings: 0, keybindings: 0, snippets: 0 });
    expect(store.read()).toEqual({ settings: '{}\n', keybindings: '[]\n', snippets: {} });
  });
});

describe('the user data store', () => {
  it('keeps files private and refuses broken ones', () => {
    const root = tmp();
    const store = createUserDataStore(root);
    store.write('settings', '{ "a": 1 }');
    expect(() => store.write('settings', '[1]')).toThrow('object');
    expect(() => store.write('keybindings', '{}')).toThrow('list');
    expect(() => store.write('settings', '{ "a": ')).toThrow('not valid JSON');
    expect(() => store.writeSnippet('../evil.json', '{}')).toThrow('snippet');
    expect(readFileSync(join(root, 'user', 'settings.json'), 'utf8')).toBe('{ "a": 1 }');
  });

  it('gives frames your settings without the ones Strukt manages', () => {
    const text = '// keep me\n{\n  "editor.fontSize": 14,\n  "workbench.statusBar.visible": true\n}\n';
    const out = withoutManaged(text);
    expect(out).toContain('// keep me');
    expect(parseJsonc(out, 's')).toEqual({ 'editor.fontSize': 14 });
    const store = createUserDataStore(tmp());
    store.write('settings', text);
    expect(parseJsonc(store.forFrame().settings, 's')).toEqual({ 'editor.fontSize': 14 });
  });

  it('keeps and forgets snippet files made in an editor', () => {
    const store = createUserDataStore(tmp());
    store.writeSnippet('mine.code-snippets', '{ "log": { "body": "console.log($1)" } }');
    expect(store.read().snippets).toEqual({
      'mine.code-snippets': '{ "log": { "body": "console.log($1)" } }',
    });
    store.deleteSnippet('mine.code-snippets');
    expect(store.read().snippets).toEqual({});
    expect(() => store.deleteSnippet('../settings.json')).toThrow('snippet');
  });

  it('sets settings and remembers the default look once', () => {
    const store = createUserDataStore(tmp());
    store.setSettings({ 'workbench.colorTheme': 'One Dark Pro Night Flat' });
    expect(store.settings()).toEqual({ 'workbench.colorTheme': 'One Dark Pro Night Flat' });
    expect(store.lookSetUp()).toBe(false);
    store.markLookSetUp();
    expect(store.lookSetUp()).toBe(true);
  });
});

describe('a snippet in a frame message', () => {
  it('takes a snippet file or its deletion, and nothing with a path', () => {
    const ok = { type: USER_SNIPPET_MESSAGE, name: 'typescript.json', content: '{}' };
    expect(parseUserSnippetMessage(ok)).toEqual(ok);
    expect(parseUserSnippetMessage({ ...ok, content: null })).toEqual({ ...ok, content: null });
    expect(parseUserSnippetMessage({ ...ok, name: '../x.json' })).toBeUndefined();
    expect(parseUserSnippetMessage({ ...ok, name: 'x.txt' })).toBeUndefined();
    expect(parseUserSnippetMessage({ ...ok, content: 5 })).toBeUndefined();
    expect(parseUserSnippetMessage({ ...ok, type: 'other' })).toBeUndefined();
  });
});

describe('user data in a frame message', () => {
  it('accepts only well-formed data', () => {
    const ok = { settings: '{}', keybindings: '[]', snippets: { 'ts.json': '{}' } };
    expect(parseUserData(ok)).toEqual(ok);
    expect(parseUserData({ ...ok, snippets: { '../x.json': '{}' } })).toBeUndefined();
    expect(parseUserData({ ...ok, settings: 1 })).toBeUndefined();
    expect(parseUserData(null)).toBeUndefined();
  });
});

describe('installing extensions with the server CLI', () => {
  it('reads what installed and what is not on Open VSX', () => {
    const output = [
      'Installing extensions...',
      "Extension 'github.copilot' not found.",
      "Extension 'zhuangtongfa.material-theme' v3.20.6 was successfully installed.",
      "Extension 'dbaeumer.vscode-eslint' v3.0.34 is already installed.",
    ].join('\n');
    expect(
      parseInstallOutput(
        ['zhuangtongfa.material-theme', 'github.copilot', 'dbaeumer.vscode-eslint', 'a.b'],
        output,
      ),
    ).toEqual({
      installed: ['zhuangtongfa.material-theme', 'dbaeumer.vscode-eslint'],
      failed: [
        { id: 'github.copilot', reason: 'Not on Open VSX.' },
        { id: 'a.b', reason: "Didn't install. Try again later." },
      ],
    });
  });
});

describe('user file messages', () => {
  it('accepts settings and keybindings only', () => {
    expect(
      parseUserFileMessage({ type: 'strukt-editor-user-file', file: 'settings', content: '{}' }),
    ).toEqual({
      type: 'strukt-editor-user-file',
      file: 'settings',
      content: '{}',
    });
    expect(
      parseUserFileMessage({ type: 'strukt-editor-user-file', file: 'tasks', content: '{}' }),
    ).toBeUndefined();
    expect(
      parseUserFileMessage({ type: 'strukt-editor-user-file', file: 'settings', content: 1 }),
    ).toBeUndefined();
  });
});
