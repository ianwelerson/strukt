import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createEditorLayers } from '../src/layers';
import { resolveTheme, themeOffer } from '../src/themeChoice';
import { installedThemes, normalizeColor, readThemeColors } from '../src/themeFiles';
import { BUILTIN_THEMES, createThemeService, findTheme } from '../src/themes';
import { createUserDataStore } from '../src/userData';
import { applyImport, previewImport, readVsCodeSetup, type InstallOutcome } from '../src/vscodeImport';

const tmp = () => mkdtempSync(join(tmpdir(), 'strukt-themes-'));
const write = (file: string, value: unknown) => {
  mkdirSync(join(file, '..'), { recursive: true });
  writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value, null, 2));
};

/** An extension folder as the editor server leaves it, listed in its extensions.json. */
function addExtension(
  extensionsDir: string,
  id: string,
  themes: { label: string; uiTheme: string; colors: Record<string, string>; id?: string }[],
) {
  const folder = `${id}-1.0.0-universal`;
  const dir = join(extensionsDir, folder);
  write(join(dir, 'package.json'), {
    name: id.split('.')[1],
    publisher: id.split('.')[0],
    contributes: {
      themes: themes.map((t, i) => ({
        label: t.label,
        uiTheme: t.uiTheme,
        path: `./themes/t${i}.json`,
        ...(t.id ? { id: t.id } : {}),
      })),
    },
  });
  themes.forEach((t, i) =>
    write(join(dir, 'themes', `t${i}.json`), `// comments are fine\n${JSON.stringify({ colors: t.colors })}`),
  );
  let list: unknown[] = [];
  try {
    list = JSON.parse(readFileSync(join(extensionsDir, 'extensions.json'), 'utf8')) as unknown[];
  } catch {
    // First one.
  }
  write(join(extensionsDir, 'extensions.json'), [
    ...list,
    { identifier: { id }, version: '1.0.0', relativeLocation: folder },
  ]);
}

const ONE_DARK = [
  {
    label: 'One Dark Pro Night Flat',
    uiTheme: 'vs-dark',
    colors: { 'editor.background': '#16191d', 'editor.foreground': '#abb2bf', focusBorder: '#528bff' },
  },
];
const SOLARIZED = [
  {
    label: 'Solarized Sand',
    uiTheme: 'vs',
    colors: {
      'editor.background': '#FDF6E3',
      'editor.foreground': '#657B83',
      'button.background': '#268bd2',
    },
  },
];

/** A fake Open VSX: search, one extension's details, and a record of what was asked. */
function fakeOpenVsx(
  extensions: { namespace: string; name: string; displayName: string; categories: string[] }[],
) {
  const asked: string[] = [];
  const server: Server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    asked.push(url.pathname + url.search);
    res.setHeader('content-type', 'application/json');
    if (url.pathname === '/api/-/search') {
      const q = (url.searchParams.get('query') ?? '').toLowerCase();
      const found = extensions.filter(
        (e) =>
          url.searchParams.get('category') === 'Themes' &&
          e.categories.includes('Themes') &&
          (!q || e.displayName.toLowerCase().includes(q)),
      );
      res.end(
        JSON.stringify({
          extensions: found.map((e) => ({
            ...e,
            version: '1.0.0',
            description: `${e.displayName} for you`,
            downloadCount: 42,
          })),
        }),
      );
      return;
    }
    const m = /^\/api\/([^/]+)\/([^/]+)$/.exec(url.pathname);
    const ext = m && extensions.find((e) => e.namespace === m[1] && e.name === m[2]);
    if (!ext) {
      res.statusCode = 404;
      res.end('{}');
      return;
    }
    res.end(JSON.stringify({ ...ext, version: '1.0.0' }));
  });
  return {
    asked,
    server,
    start: () =>
      new Promise<string>((resolve) =>
        server.listen(0, '127.0.0.1', () =>
          resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api`),
        ),
      ),
  };
}

let servers: Server[] = [];
afterEach(() => {
  for (const s of servers) s.close();
  servers = [];
});

function setup(options: { vscodeTheme?: string; vscodeExtension?: string } = {}) {
  const root = tmp();
  const store = createUserDataStore(join(root, 'editor'));
  const extensionsDir = join(root, 'editor', 'extensions');
  mkdirSync(extensionsDir, { recursive: true });
  const vscode = { userDir: join(root, 'Code', 'User'), extensionsDir: join(root, 'vscode-extensions') };
  if (options.vscodeTheme)
    write(join(vscode.userDir, 'settings.json'), { 'workbench.colorTheme': options.vscodeTheme });
  if (options.vscodeExtension) addExtension(vscode.extensionsDir, options.vscodeExtension, SOLARIZED);
  // The REH installing from the gallery: the fake gallery's themes land in the folder.
  const installs: string[][] = [];
  const gallery: Record<string, { label: string; uiTheme: string; colors: Record<string, string> }[]> = {
    'zhuangtongfa.material-theme': ONE_DARK,
    'sand.solarized-sand': SOLARIZED,
  };
  const install = async (ids: string[]): Promise<InstallOutcome> => {
    installs.push(ids);
    for (const id of ids) if (gallery[id]) addExtension(extensionsDir, id, gallery[id]);
    return {
      installed: ids.filter((id) => gallery[id]),
      failed: ids.filter((id) => !gallery[id]).map((id) => ({ id, reason: 'Not found.' })),
    };
  };
  return { root, store, extensionsDir, vscode, installs, install };
}

describe('which theme is in use', () => {
  it('is the default with nothing set', () => {
    expect(resolveTheme(undefined, null)).toEqual({ name: 'One Dark Pro Night Flat', source: 'default' });
    expect(resolveTheme('  ', null)).toEqual({ name: 'One Dark Pro Night Flat', source: 'default' });
    // Strukt wrote its default once, with no record.
    expect(resolveTheme('One Dark Pro Night Flat', null).source).toBe('default');
  });

  it('is imported when the import brought it', () => {
    expect(resolveTheme('Solarized Sand', { name: 'Solarized Sand', source: 'imported', at: 1 })).toEqual({
      name: 'Solarized Sand',
      source: 'imported',
    });
  });

  it('is yours when you chose it, or set it yourself anywhere', () => {
    expect(resolveTheme('Light Modern', { name: 'Light Modern', source: 'chosen', at: 1 }).source).toBe(
      'chosen',
    );
    // The record is about another theme: someone changed the setting since, so it's yours.
    expect(resolveTheme('Dark+', { name: 'Solarized Sand', source: 'imported', at: 1 }).source).toBe(
      'chosen',
    );
    expect(resolveTheme('Dark+', null).source).toBe('chosen');
  });

  it('offers your VS Code theme only while the default is in use', () => {
    const def = { name: 'One Dark Pro Night Flat', source: 'default' as const };
    expect(themeOffer(def, 'Solarized Sand', null)).toBe('Solarized Sand');
    expect(themeOffer(def, 'One Dark Pro Night Flat', null)).toBeNull();
    expect(themeOffer(def, null, null)).toBeNull();
    expect(
      themeOffer(def, 'Solarized Sand', { name: def.name, source: 'default', at: 1, offerDismissed: true }),
    ).toBeNull();
    expect(themeOffer({ name: 'Dark+', source: 'chosen' }, 'Solarized Sand', null)).toBeNull();
  });
});

describe('theme files', () => {
  it('reads colors through include, with comments, in one hex form', () => {
    const dir = tmp();
    write(join(dir, 'base.json'), {
      colors: { 'editor.background': '#111', 'editor.foreground': '#EEEEEE' },
    });
    write(
      join(dir, 'theme.json'),
      `{ // mine\n "include": "./base.json", "colors": { "editor.background": "#222222FF", "x.y": "red", "a.b": "#12345680", }, }`,
    );
    expect(readThemeColors(join(dir, 'theme.json'))).toEqual({
      'editor.background': '#222222',
      'editor.foreground': '#eeeeee',
      'a.b': '#12345680',
    });
    // Nothing outside the extension's folder.
    write(join(dir, 'ext', 'escape.json'), { include: '../base.json' });
    expect(readThemeColors(join(dir, 'ext', 'escape.json'), join(dir, 'ext'))).toEqual({});
    expect(normalizeColor('#abc')).toBe('#aabbcc');
    expect(normalizeColor('rgb(0,0,0)')).toBeUndefined();
  });

  it('knows the editor’s built-in themes, dark and light', () => {
    const dark = findTheme(BUILTIN_THEMES, 'Default Dark Modern');
    const light = findTheme(BUILTIN_THEMES, 'Light Modern');
    expect(dark?.uiTheme).toBe('vs-dark');
    expect(dark?.colors['editor.background']).toBe('#1f1f1f');
    expect(light?.uiTheme).toBe('vs');
    expect(light?.colors['editor.background']).toBe('#ffffff');
    expect(findTheme(BUILTIN_THEMES, 'dark (visual studio)')?.name).toBe('Visual Studio Dark');
  });
});

describe('the theme service', () => {
  it('starts on the default, listing the built-in themes, without colors until it installs', () => {
    const t = setup();
    const themes = createThemeService({ store: t.store, extensionsDir: t.extensionsDir, install: t.install });
    const state = themes.state();
    expect(state).toMatchObject({
      name: 'One Dark Pro Night Flat',
      source: 'default',
      installed: false,
      kind: 'dark',
      offer: null,
    });
    expect(state.colors).toEqual({});
    expect(state.themes.map((x) => x.label)).toContain('Light Modern');
    expect(state.themes.every((x) => x.extension === null)).toBe(true);

    addExtension(t.extensionsDir, 'zhuangtongfa.material-theme', ONE_DARK);
    const after = themes.state();
    expect(after.installed).toBe(true);
    expect(after.colors['editor.background']).toBe('#16191d');
    expect(after.themes.at(-1)).toMatchObject({
      name: 'One Dark Pro Night Flat',
      extension: 'zhuangtongfa.material-theme',
      swatch: { bg: '#16191d', accent: '#528bff' },
    });
  });

  it('applies a theme to your editor settings for every space, light or dark', () => {
    const t = setup();
    const themes = createThemeService({
      store: t.store,
      extensionsDir: t.extensionsDir,
      install: t.install,
      now: () => 5,
    });
    const light = themes.set('Default Light Modern');
    expect(light).toMatchObject({
      name: 'Light Modern',
      label: 'Light Modern',
      source: 'chosen',
      kind: 'light',
    });
    expect(light.colors['editor.background']).toBe('#ffffff');
    expect(t.store.settings()['workbench.colorTheme']).toBe('Light Modern');
    expect(t.store.themeRecord()).toEqual({ name: 'Light Modern', source: 'chosen', at: 5 });
    expect(themes.set('Dark Modern').kind).toBe('dark');
    expect(() => themes.set('Nope Theme')).toThrow(
      "Nope Theme isn't installed. Search for it to install it from Open VSX.",
    );
  });

  it('offers your VS Code theme, reading VS Code only, and uses it as imported', async () => {
    const t = setup({ vscodeTheme: 'Solarized Sand', vscodeExtension: 'sand.solarized-sand' });
    const before = readFileSync(join(t.vscode.userDir, 'settings.json'), 'utf8');
    const api = fakeOpenVsx([
      { namespace: 'sand', name: 'solarized-sand', displayName: 'Solarized Sand', categories: ['Themes'] },
    ]);
    servers.push(api.server);
    const themes = createThemeService({
      store: t.store,
      extensionsDir: t.extensionsDir,
      install: t.install,
      vscode: t.vscode,
      openVsxApi: await api.start(),
    });
    expect(themes.state().offer).toEqual({
      name: 'Solarized Sand',
      extension: 'sand.solarized-sand',
      installed: false,
    });

    const done = await themes.install('sand.solarized-sand', { use: 'Solarized Sand', from: 'vscode' });
    expect(done.applied).toBe('Solarized Sand');
    expect(done.state).toMatchObject({
      name: 'Solarized Sand',
      source: 'imported',
      kind: 'light',
      offer: null,
    });
    expect(done.state.colors['editor.background']).toBe('#fdf6e3');
    expect(t.installs).toEqual([['sand.solarized-sand']]);
    expect(readFileSync(join(t.vscode.userDir, 'settings.json'), 'utf8')).toBe(before);
  });

  it('forgets the offer once you say no', () => {
    const t = setup({ vscodeTheme: 'Dark+' });
    const themes = createThemeService({
      store: t.store,
      extensionsDir: t.extensionsDir,
      install: t.install,
      vscode: t.vscode,
    });
    expect(themes.state().offer).toEqual({ name: 'Dark+', extension: null, installed: true });
    expect(themes.dismissOffer().offer).toBeNull();
    expect(themes.state().source).toBe('default');
  });

  it('searches Open VSX for themes and installs one, only from there', async () => {
    const t = setup();
    const api = fakeOpenVsx([
      { namespace: 'sand', name: 'solarized-sand', displayName: 'Solarized Sand', categories: ['Themes'] },
      {
        namespace: 'zhuangtongfa',
        name: 'material-theme',
        displayName: 'One Dark Pro',
        categories: ['Themes'],
      },
      { namespace: 'lint', name: 'linter', displayName: 'A Linter', categories: ['Linters'] },
    ]);
    servers.push(api.server);
    const themes = createThemeService({
      store: t.store,
      extensionsDir: t.extensionsDir,
      install: t.install,
      openVsxApi: await api.start(),
    });

    const found = await themes.search('solar');
    expect(found.error).toBeNull();
    expect(found.results).toEqual([
      {
        id: 'sand.solarized-sand',
        name: 'Solarized Sand',
        publisher: 'sand',
        description: 'Solarized Sand for you',
        version: '1.0.0',
        downloads: 42,
        installed: false,
      },
    ]);
    expect(api.asked.at(-1)).toContain('category=Themes');
    expect((await themes.search('')).results).toHaveLength(2);

    // Not a theme, not on Open VSX: refused before anything installs.
    await expect(themes.install('lint.linter')).rejects.toThrow(
      'A Linter isn’t a theme on Open VSX, so it wasn’t installed.',
    );
    await expect(themes.install('nobody.nothing')).rejects.toThrow(
      'nobody.nothing isn’t on Open VSX, so it can’t be installed.',
    );
    await expect(themes.install('../x')).rejects.toThrow('That is not an extension id.');
    expect(t.installs).toEqual([]);

    // One theme in it: it applies at once.
    const done = await themes.install('Sand.Solarized-Sand');
    expect(done.applied).toBe('Solarized Sand');
    expect(done.state.source).toBe('chosen');
    expect((await themes.search('solar')).results[0]?.installed).toBe(true);
    expect(installedThemes(t.extensionsDir).map((x) => x.name)).toEqual(['Solarized Sand']);
  });

  it('says when Open VSX can’t be reached', async () => {
    const t = setup();
    const themes = createThemeService({
      store: t.store,
      extensionsDir: t.extensionsDir,
      install: t.install,
      openVsxApi: 'http://127.0.0.1:9/api',
    });
    expect(await themes.search('x')).toEqual({
      results: [],
      error: 'Open VSX can’t be reached. Check the connection and search again.',
    });
    await expect(themes.install('sand.solarized-sand')).rejects.toThrow(
      'Open VSX can’t be reached, so nothing was installed.',
    );
  });
});

describe('your choice over the VS Code import', () => {
  const vscodeWith = (theme: string) => {
    const dir = tmp();
    write(join(dir, 'User', 'settings.json'), { 'workbench.colorTheme': theme, 'editor.fontSize': 15 });
    return { userDir: join(dir, 'User'), extensionsDir: join(dir, 'extensions') };
  };

  it('brings VS Code’s theme over as imported while you haven’t chosen one', async () => {
    const t = setup();
    const paths = vscodeWith('Solarized Sand');
    await applyImport({ setup: readVsCodeSetup(paths), store: t.store, install: t.install, now: 9 });
    expect(t.store.settings()['workbench.colorTheme']).toBe('Solarized Sand');
    expect(resolveTheme(t.store.settings()['workbench.colorTheme'], t.store.themeRecord()).source).toBe(
      'imported',
    );
  });

  it('keeps a theme you chose, and says so in the preview', async () => {
    const t = setup();
    createThemeService({ store: t.store, extensionsDir: t.extensionsDir, install: t.install }).set(
      'Light Modern',
    );
    const paths = vscodeWith('Solarized Sand');
    const preview = await previewImport({
      setup: readVsCodeSetup(paths),
      lookup: async () => null,
      store: t.store,
    });
    expect(preview).toMatchObject({ theme: 'Solarized Sand', themeKept: 'Light Modern' });
    await applyImport({ setup: readVsCodeSetup(paths), store: t.store, install: t.install });
    expect(t.store.settings()).toMatchObject({
      'workbench.colorTheme': 'Light Modern',
      'editor.fontSize': 15,
    });
    expect(t.store.themeRecord()?.source).toBe('chosen');
  });
});

describe('one theme for every space', () => {
  it('moves a theme picked in a space’s editor to the app, and no space keeps its own', () => {
    const t = setup();
    const layers = createEditorLayers(join(t.root, 'editor'), t.store);
    t.store.setSettings({ 'workbench.colorTheme': 'One Dark Pro Night Flat' });
    layers.set({ scope: 'space', id: 's2' }, 'editor.fontSize', 20);

    const changed = layers.saveFromSpace(
      'p1',
      's1',
      'settings',
      JSON.stringify({ 'workbench.colorTheme': 'Light Modern', 'editor.tabSize': 4 }),
    );
    expect(changed).toEqual(['workbench.colorTheme']);
    expect(t.store.settings()['workbench.colorTheme']).toBe('Light Modern');
    expect(t.store.themeRecord()?.source).toBe('chosen');
    expect(layers.layer({ scope: 'space', id: 's1' }).settings).toEqual({ 'editor.tabSize': 4 });
    // Another space, with layers of its own, gets the app's theme.
    expect(JSON.parse(layers.merged('p1', 's2').settings)).toMatchObject({
      'workbench.colorTheme': 'Light Modern',
      'editor.fontSize': 20,
    });
    // The same theme again is no change.
    expect(
      layers.saveFromSpace(
        'p1',
        's1',
        'settings',
        JSON.stringify({ 'workbench.colorTheme': 'Light Modern' }),
      ),
    ).toEqual([]);
    expect(() => layers.set({ scope: 'project', id: 'p1' }, 'workbench.colorTheme', 'Dark+')).toThrow(
      'The theme is the same for every space. Change it in Settings › Appearance.',
    );
  });
});
