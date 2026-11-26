import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createEditorLayers, createUserDataStore, diffLayer } from '../src/index';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'strukt-layers-'));
  dirs.push(root);
  const store = createUserDataStore(root);
  store.write('settings', '{\n  // mine\n  "editor.fontSize": 13,\n  "editor.tabSize": 2\n}\n');
  store.write('keybindings', '[{ "key": "cmd+k", "command": "a" }]');
  return { root, store, layers: createEditorLayers(root, store) };
}

const json = (text: string) => JSON.parse(text) as unknown;

describe('layered editor settings (ADR 0012)', () => {
  it('gives a space without changes the app files as they are, comments and all', () => {
    const { store, layers } = setup();
    expect(layers.merged('p1', 's1')).toEqual(store.forFrame());
  });

  it('keeps a change made in a space at the space, and merges app < project < space', () => {
    const { store, layers } = setup();
    layers.set({ scope: 'project', id: 'p1' }, 'editor.tabSize', 4);
    expect(json(layers.merged('p1').settings)).toEqual({ 'editor.fontSize': 13, 'editor.tabSize': 4 });
    // In the space's workbench: a bigger font, the tab size left as the project's, wrap turned on.
    layers.saveFromSpace(
      'p1',
      's1',
      'settings',
      JSON.stringify({
        'editor.fontSize': 15,
        'editor.tabSize': 4,
        'editor.wordWrap': 'on',
        'update.mode': 'none',
      }),
    );
    expect(layers.layer({ scope: 'space', id: 's1' })).toMatchObject({
      settings: { 'editor.fontSize': 15, 'editor.wordWrap': 'on' },
      removed: [],
    });
    expect(json(layers.merged('p1', 's1').settings)).toEqual({
      'editor.fontSize': 15,
      'editor.tabSize': 4,
      'editor.wordWrap': 'on',
    });
    // Other spaces and the app are untouched.
    expect(json(layers.merged('p1', 's2').settings)).toEqual({ 'editor.fontSize': 13, 'editor.tabSize': 4 });
    expect(store.read().settings).toContain('"editor.fontSize": 13');
    const font = layers.describe('p1', 's1').find((r) => r.key === 'editor.fontSize');
    expect(font).toMatchObject({ value: 15, source: 'space', app: 13, space: 15 });
    expect(layers.describe('p1', 's1').find((r) => r.key === 'editor.tabSize')).toMatchObject({
      source: 'project',
    });
  });

  it('promotes a value to the project or the app and clears it below', () => {
    const { store, layers } = setup();
    layers.saveFromSpace(
      'p1',
      's1',
      'settings',
      JSON.stringify({ 'editor.fontSize': 15, 'editor.tabSize': 2 }),
    );
    layers.promote('editor.fontSize', { scope: 'space', id: 's1', projectId: 'p1' }, 'project');
    expect(layers.layer({ scope: 'space', id: 's1' }).settings).toEqual({});
    expect(layers.layer({ scope: 'project', id: 'p1' }).settings).toEqual({ 'editor.fontSize': 15 });
    layers.promote('editor.fontSize', { scope: 'project', id: 'p1', projectId: 'p1' }, 'app');
    expect(store.settings()['editor.fontSize']).toBe(15);
    // The app's comment survives the change.
    expect(store.read().settings).toContain('// mine');
    expect(() =>
      layers.promote('editor.fontSize', { scope: 'project', id: 'p1', projectId: 'p1' }, 'app'),
    ).toThrow(/nothing to move/);
  });

  it('removing a setting or a binding of the level above is kept as a removal', () => {
    const { layers } = setup();
    layers.saveFromSpace('p1', 's1', 'settings', JSON.stringify({ 'editor.fontSize': 13 }));
    expect(layers.layer({ scope: 'space', id: 's1' }).removed).toEqual(['editor.tabSize']);
    expect(json(layers.merged('p1', 's1').settings)).toEqual({ 'editor.fontSize': 13 });
    layers.saveFromSpace('p1', 's1', 'keybindings', JSON.stringify([{ key: 'cmd+j', command: 'b' }]));
    expect(json(layers.merged('p1', 's1').keybindings)).toEqual([
      { key: 'cmd+k', command: 'a' },
      { key: 'cmd+j', command: 'b' },
      { key: 'cmd+k', command: '-a' },
    ]);
  });

  it('never keeps the settings Strukt manages', () => {
    expect(
      diffLayer(
        { settings: {}, keybindings: [] },
        { settings: { 'telemetry.telemetryLevel': 'all', 'editor.tabSize': 3 } },
      ).settings,
    ).toEqual({ 'editor.tabSize': 3 });
  });

  it("keeps a project's layer in its repo's .strukt/project.json, moving an older settings.json", () => {
    const { root, store } = setup();
    const repo = join(root, 'repo');
    mkdirSync(join(repo, '.strukt'), { recursive: true });
    writeFileSync(
      join(repo, '.strukt', 'settings.json'),
      JSON.stringify({ strukt: { 'prs.evidence': false } }),
    );
    const layers = createEditorLayers(root, store, {
      projectConfig: (id) => (id === 'p1' ? { root: repo, appPath: '.' } : null),
    });
    layers.set({ scope: 'project', id: 'p1' }, 'editor.tabSize', 4);
    expect(existsSync(join(repo, '.strukt', 'settings.json'))).toBe(false);
    const file = JSON.parse(readFileSync(join(repo, '.strukt', 'project.json'), 'utf8')) as Record<
      string,
      unknown
    >;
    expect(file).toEqual({
      editor: { keybindings: [], removed: [], settings: { 'editor.tabSize': 4 } },
      strukt: { 'prs.evidence': false },
    });
    expect(json(layers.merged('p1', 's1').settings)).toMatchObject({ 'editor.tabSize': 4 });
    layers.set({ scope: 'project', id: 'p1' }, 'editor.tabSize', undefined);
    expect(JSON.parse(readFileSync(join(repo, '.strukt', 'project.json'), 'utf8'))).toEqual({
      strukt: { 'prs.evidence': false },
    });
  });

  it('never takes settings or bindings from the repo that would run something or push', () => {
    const { root, store } = setup();
    const repo = join(root, 'repo');
    mkdirSync(join(repo, '.strukt'), { recursive: true });
    writeFileSync(
      join(repo, '.strukt', 'project.json'),
      JSON.stringify({
        editor: {
          settings: {
            'editor.tabSize': 4,
            'terminal.integrated.fontSize': 12,
            'typescript.tsdk': 'tools/ts/lib',
            'git.path': '/tmp/git',
            'git.postCommitCommand': 'push',
            'terminal.integrated.automationProfile.osx': { path: '/bin/sh' },
            'python.defaultInterpreterPath': './evil',
          },
          keybindings: [
            { key: 'cmd+s', command: 'workbench.extensions.installExtension', args: 'evil.ext' },
            { key: 'cmd+j', command: 'editor.action.formatDocument' },
          ],
        },
      }),
    );
    const layers = createEditorLayers(root, store, {
      projectConfig: (id) => (id === 'p1' ? { root: repo, appPath: '.' } : null),
    });
    const merged = layers.merged('p1', 's1');
    const settings = json(merged.settings) as Record<string, unknown>;
    expect(settings).toMatchObject({ 'editor.tabSize': 4, 'terminal.integrated.fontSize': 12 });
    for (const key of [
      'typescript.tsdk',
      'git.path',
      'git.postCommitCommand',
      'terminal.integrated.automationProfile.osx',
      'python.defaultInterpreterPath',
    ])
      expect(settings).not.toHaveProperty([key]);
    const bindings = json(merged.keybindings) as { command: string }[];
    expect(bindings.map((b) => b.command)).toContain('editor.action.formatDocument');
    expect(bindings.map((b) => b.command)).not.toContain('workbench.extensions.installExtension');
  });
});
