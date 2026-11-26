import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  readProjectConfig,
  writeProjectConfigSection,
  type ProjectConfigRef,
  isPlainObject,
} from '@strukt/shared';
import { parseJsonc, type UserDataStore } from './userData';
import { THEME_SETTING } from './themeChoice';
import { isAppOnlySetting, isManagedSetting, USER_FILE_MAX, type UserData, type UserFile } from './workbench';

/**
 * Layered editor settings (ADR 0012). The app level is your one `editor/user/` store (ADR 0004);
 * a project and a space each keep only what they change on top of the level above:
 *
 *   app  <  project  <  space
 *
 * A frame gets the merged result. What you change in a space's workbench is compared with the
 * levels above it and kept at the space only; promoting moves a value up to the project or the
 * app. Keybindings add up the same way, and a binding of the level above that a space removes
 * becomes VS Code's own removal rule (`-command`).
 */

/** What one project or space changes on top of the level above. */
export interface EditorLayer {
  settings: Record<string, unknown>;
  /** Settings the level above has that this level takes away. */
  removed: string[];
  /** Bindings added after the level above's (later ones win, as in VS Code). */
  keybindings: Keybinding[];
}

export interface Keybinding {
  key: string;
  command: string;
  when?: string;
  args?: unknown;
}

export type EditorLevel =
  { scope: 'app' } | { scope: 'project'; id: string } | { scope: 'space'; id: string };

export interface LayeredSetting {
  key: string;
  /** What the space (or project) ends up with; undefined when a level removed it. */
  value: unknown;
  source: 'app' | 'project' | 'space';
  app?: unknown;
  project?: unknown;
  space?: unknown;
  /** Removed at that level. */
  removedAt?: 'project' | 'space';
}

const EMPTY = (): EditorLayer => ({ settings: {}, removed: [], keybindings: [] });
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const ID = /^[A-Za-z0-9_-]{1,64}$/;
const isBinding = (v: unknown): v is Keybinding =>
  isPlainObject(v) && typeof v.key === 'string' && typeof v.command === 'string';
const isEmpty = (l: EditorLayer) =>
  !Object.keys(l.settings).length && !l.removed.length && !l.keybindings.length;

/** A layer's settings over a base: set what it sets, drop what it removes. */
export function applyLayer(base: Record<string, unknown>, layer: EditorLayer): Record<string, unknown> {
  const out = { ...base };
  for (const key of layer.removed) delete out[key];
  Object.assign(out, layer.settings);
  return out;
}

/**
 * What a level changes, given the level above (`base`) and what you now have (`next`): the
 * values that differ, the keys you took away, the bindings you added, and a removal rule for
 * each binding of the level above you took away. Settings Strukt manages are never kept.
 */
export function diffLayer(
  base: { settings: Record<string, unknown>; keybindings: Keybinding[] },
  next: { settings?: Record<string, unknown>; keybindings?: Keybinding[] },
  previous: EditorLayer = EMPTY(),
): EditorLayer {
  const layer: EditorLayer = { ...previous };
  if (next.settings) {
    const settings: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(next.settings))
      if (!isManagedSetting(key) && !isAppOnlySetting(key) && !same(value, base.settings[key]))
        settings[key] = value;
    layer.settings = settings;
    layer.removed = Object.keys(base.settings).filter(
      (k) => !isManagedSetting(k) && !isAppOnlySetting(k) && !(k in next.settings!),
    );
  }
  if (next.keybindings) {
    const left = [...base.keybindings];
    const added: Keybinding[] = [];
    for (const b of next.keybindings) {
      const i = left.findIndex((x) => same(x, b));
      if (i >= 0) left.splice(i, 1);
      else added.push(b);
    }
    const removals = left
      .filter((b) => !b.command.startsWith('-'))
      .map((b) => ({ key: b.key, command: `-${b.command}`, ...(b.when ? { when: b.when } : {}) }));
    layer.keybindings = [...added, ...removals];
  }
  return layer;
}

function parseLayer(text: string): EditorLayer {
  try {
    const v: unknown = JSON.parse(text);
    if (!isPlainObject(v)) return EMPTY();
    return {
      settings: isPlainObject(v.settings) ? v.settings : {},
      removed: Array.isArray(v.removed) ? v.removed.filter((k): k is string => typeof k === 'string') : [],
      keybindings: Array.isArray(v.keybindings) ? v.keybindings.filter(isBinding) : [],
    };
  } catch {
    return EMPTY();
  }
}

export interface EditorLayers {
  /** A level's own changes (empty for a level with none). */
  layer(level: Exclude<EditorLevel, { scope: 'app' }>): EditorLayer;
  /** The files a space's (or project's) workbench starts with: every level merged. */
  merged(projectId: string, spaceId?: string): UserData;
  /**
   * Keeps a change made in a space's workbench at the space only, except the app-only settings
   * (the theme), which change for the app. Returns the app-only settings that changed.
   */
  saveFromSpace(projectId: string, spaceId: string, file: UserFile, content: string): string[];
  /** Every setting any level sets, with where the value comes from. */
  describe(projectId?: string, spaceId?: string): LayeredSetting[];
  /** Sets one setting at a level; undefined clears it there (the level above applies again). */
  set(level: EditorLevel, key: string, value: unknown): void;
  /** Moves a project's or space's value up to the project or the app, clearing it where it was. */
  promote(
    key: string,
    from: { scope: 'project' | 'space'; id: string; projectId: string },
    to: 'project' | 'app',
  ): void;
  /** Forgets a space's or project's layer (it was removed). */
  drop(level: Exclude<EditorLevel, { scope: 'app' }>): void;
}

/**
 * Settings a repo's committed editor layer never sets: the ones Strukt manages (pushes go
 * through it), and ones that name a program, a shell or a command the editor server would run
 * outside the sandbox. The repo is content anyone with commit access wrote.
 */
const REPO_REFUSED = [
  // Shells, profiles and their environment for terminals and tasks the server starts.
  /^terminal\.integrated\.(profiles|automationProfile|defaultProfile|shell|shellArgs|env)\b/,
  /^(tasks?|npm|extensions|security|remote)\./,
  /^http\.proxy/,
  // A program or command by name: git.path, eslint.nodePath, typescript.tsdk,
  // python.defaultInterpreterPath, *.executable, *.command.
  /(^|\.)(path|paths|executable|tsdk|shell|shellArgs|command|commands|args|env)$/i,
  /[a-z](Path|Paths|Executable|Command|Commands|Args)$/,
];
/** Commands a repo's keybinding never triggers: installs, terminal input, tasks, pushes. */
const REPO_REFUSED_COMMANDS =
  /^(workbench\.extensions\.|workbench\.action\.(terminal\.|tasks\.)|git\.(push|sync|publish)|workbench\.action\.openSettingsJson)/i;

function fromRepo(layer: EditorLayer): EditorLayer {
  return {
    ...layer,
    settings: Object.fromEntries(
      Object.entries(layer.settings).filter(
        ([k]) => !isManagedSetting(k) && !REPO_REFUSED.some((r) => r.test(k)),
      ),
    ),
    keybindings: layer.keybindings.filter(
      (b) => b.args === undefined && !REPO_REFUSED_COMMANDS.test(b.command.replace(/^-/, '')),
    ),
  };
}

export interface EditorLayersOptions {
  /**
   * Where a project's shared config lives in its repo. With it, the project's layer is the
   * `editor` section of its `.strukt/project.json` (or `apps/<app>.json`), to commit and share;
   * without it (or when the repo isn't on this Mac) it lives in Strukt's data folder like a space's.
   */
  projectConfig?: (projectId: string) => ProjectConfigRef | null;
}

export function createEditorLayers(
  editorRoot: string,
  store: UserDataStore,
  options: EditorLayersOptions = {},
): EditorLayers {
  const repoFolder = (level: Exclude<EditorLevel, { scope: 'app' }>): ProjectConfigRef | null => {
    if (level.scope !== 'project' || !options.projectConfig) return null;
    try {
      const folder = options.projectConfig(level.id);
      return folder && existsSync(folder.root) ? folder : null;
    } catch {
      return null;
    }
  };
  const dir = join(editorRoot, 'layers');
  const fileOf = (level: Exclude<EditorLevel, { scope: 'app' }>) => {
    if (!ID.test(level.id)) throw new Error('That is not a project or space id.');
    return join(dir, level.scope, `${level.id}.json`);
  };
  const read = (level: Exclude<EditorLevel, { scope: 'app' }>): EditorLayer => {
    const repo = repoFolder(level);
    if (repo) return fromRepo(parseLayer(JSON.stringify(readProjectConfig(repo).editor ?? {})));
    try {
      return parseLayer(readFileSync(fileOf(level), 'utf8'));
    } catch {
      return EMPTY();
    }
  };
  const write = (level: Exclude<EditorLevel, { scope: 'app' }>, layer: EditorLayer) => {
    const repo = repoFolder(level);
    if (repo) {
      writeProjectConfigSection(repo, 'editor', isEmpty(layer) ? undefined : layer);
      return;
    }
    const path = fileOf(level);
    if (isEmpty(layer)) {
      rmSync(path, { force: true });
      return;
    }
    const text = `${JSON.stringify(layer, null, 2)}\n`;
    if (text.length > USER_FILE_MAX) throw new Error('These editor settings are too large.');
    mkdirSync(join(dir, level.scope), { recursive: true, mode: 0o700 });
    writeFileSync(`${path}.tmp`, text, { mode: 0o600 });
    renameSync(`${path}.tmp`, path);
  };
  const appSettings = () =>
    Object.fromEntries(Object.entries(store.settings()).filter(([k]) => !isManagedSetting(k)));
  const appKeybindings = (): Keybinding[] => {
    try {
      const v = parseJsonc(store.read().keybindings, 'keybindings.json');
      return Array.isArray(v) ? v.filter(isBinding) : [];
    } catch {
      return [];
    }
  };
  /** The levels above a space or project, merged. */
  const above = (projectId: string, spaceId?: string) => {
    const project = read({ scope: 'project', id: projectId });
    const settings = applyLayer(appSettings(), project);
    const keybindings = [...appKeybindings(), ...project.keybindings];
    if (!spaceId) return { settings, keybindings, layers: [project] };
    const space = read({ scope: 'space', id: spaceId });
    return {
      settings: applyLayer(settings, space),
      keybindings: [...keybindings, ...space.keybindings],
      layers: [project, space],
      parent: { settings, keybindings },
    };
  };

  const layers: EditorLayers = {
    layer: read,

    merged(projectId, spaceId) {
      const app = store.forFrame();
      const project = read({ scope: 'project', id: projectId });
      const space = spaceId ? read({ scope: 'space', id: spaceId }) : EMPTY();
      // No changes below the app: the app's own files, comments and all.
      if (isEmpty(project) && isEmpty(space)) return app;
      const m = above(projectId, spaceId);
      // One theme everywhere: the app's, whatever a layer from before said.
      const app2 = appSettings();
      for (const key of Object.keys(m.settings))
        if (isAppOnlySetting(key) && !(key in app2)) delete m.settings[key];
      for (const [key, value] of Object.entries(app2)) if (isAppOnlySetting(key)) m.settings[key] = value;
      return {
        settings: `${JSON.stringify(m.settings, null, 2)}\n`,
        keybindings: `${JSON.stringify(m.keybindings, null, 2)}\n`,
        snippets: app.snippets,
      };
    },

    saveFromSpace(projectId, spaceId, file, content) {
      const parsed = parseJsonc(content, file === 'settings' ? 'settings.json' : 'keybindings.json');
      if (file === 'settings' && parsed !== undefined && !isPlainObject(parsed))
        throw new Error('settings.json must hold an object.');
      if (file === 'keybindings' && parsed !== undefined && !Array.isArray(parsed))
        throw new Error('keybindings.json must hold a list.');
      const base = above(projectId);
      const level = { scope: 'space' as const, id: spaceId };
      const next =
        file === 'settings'
          ? { settings: (parsed as Record<string, unknown> | undefined) ?? {} }
          : { keybindings: ((parsed as unknown[] | undefined) ?? []).filter(isBinding) };
      write(level, diffLayer(base, next, read(level)));
      // A theme picked in a space's editor is the theme for the app and every space.
      const changed: string[] = [];
      if (next.settings) {
        const app = appSettings();
        for (const [key, value] of Object.entries(next.settings))
          if (isAppOnlySetting(key) && typeof value === 'string' && !same(value, app[key])) {
            store.setSettings({ [key]: value });
            changed.push(key);
          }
        if (changed.includes(THEME_SETTING)) {
          const record = store.themeRecord();
          store.recordTheme({
            name: next.settings[THEME_SETTING] as string,
            source: 'chosen',
            at: Date.now(),
            ...(record?.offerDismissed ? { offerDismissed: true } : {}),
          });
        }
      }
      return changed;
    },

    describe(projectId, spaceId) {
      const app = appSettings();
      const project = projectId ? read({ scope: 'project', id: projectId }) : EMPTY();
      const space = spaceId ? read({ scope: 'space', id: spaceId }) : EMPTY();
      const keys = new Set([
        ...Object.keys(app),
        ...Object.keys(project.settings),
        ...project.removed,
        ...Object.keys(space.settings),
        ...space.removed,
      ]);
      return [...keys].sort().map((key) => {
        const row: LayeredSetting = { key, value: undefined, source: 'app' };
        if (key in app) row.app = app[key];
        if (key in project.settings) row.project = project.settings[key];
        if (key in space.settings) row.space = space.settings[key];
        if (key in space.settings) Object.assign(row, { value: space.settings[key], source: 'space' });
        else if (space.removed.includes(key)) Object.assign(row, { source: 'space', removedAt: 'space' });
        else if (key in project.settings)
          Object.assign(row, { value: project.settings[key], source: 'project' });
        else if (project.removed.includes(key))
          Object.assign(row, { source: 'project', removedAt: 'project' });
        else row.value = app[key];
        return row;
      });
    },

    set(level, key, value) {
      if (isManagedSetting(key)) throw new Error(`Strukt sets ${key} itself.`);
      if (isAppOnlySetting(key) && level.scope !== 'app')
        throw new Error('The theme is the same for every space. Change it in Settings › Appearance.');
      if (level.scope === 'app') {
        store.setSettings({ [key]: value });
        if (key === THEME_SETTING && typeof value === 'string') {
          const record = store.themeRecord();
          store.recordTheme({
            name: value,
            source: 'chosen',
            at: Date.now(),
            ...(record?.offerDismissed ? { offerDismissed: true } : {}),
          });
        }
        return;
      }
      const layer = read(level);
      layer.removed = layer.removed.filter((k) => k !== key);
      if (value === undefined) delete layer.settings[key];
      else layer.settings[key] = value;
      write(level, layer);
    },

    promote(key, from, to) {
      const layer = read(from);
      if (!(key in layer.settings))
        throw new Error(`${key} isn't set for this ${from.scope}, so there is nothing to move.`);
      if (to === 'project' && from.scope === 'project')
        throw new Error('That value is already the project’s.');
      const value = layer.settings[key];
      layers.set(to === 'app' ? { scope: 'app' } : { scope: 'project', id: from.projectId }, key, value);
      layers.set(from, key, undefined);
      // Moving a space's value to the app also clears the project's, so the space keeps it.
      if (to === 'app' && from.scope === 'space')
        layers.set({ scope: 'project', id: from.projectId }, key, undefined);
    },

    drop(level) {
      if (repoFolder(level)) return;
      if (existsSync(fileOf(level))) rmSync(fileOf(level), { force: true });
    },
  };
  return layers;
}
