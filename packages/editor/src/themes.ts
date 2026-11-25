import { OPEN_VSX_API } from './pin';
import BUILTIN from './builtinThemes.json' with { type: 'json' };
import {
  migrateThemeName,
  resolveTheme,
  THEME_SETTING,
  themeOffer,
  type ThemeRecord,
  type ThemeSource,
} from './themeChoice';
import {
  installedThemes,
  isLightUiTheme,
  readThemeColors,
  vscodeThemeExtension,
  withBaseColors,
  type BuiltinTheme,
  type ThemeColors,
  type ThemeContribution,
  type UiTheme,
} from './themeFiles';
import type { UserDataStore } from './userData';
import { isExtensionId, readVsCodeSetup, type InstallOutcome, type VsCodePaths } from './vscodeImport';
import { DEFAULT_LOOK } from './workbench';

/**
 * One theme for the app and every editor (ADR 0036): the themes you can pick (the editor's
 * built-in ones and those installed extensions bring), theme extensions on Open VSX, and
 * applying one to your editor settings, from where every space's editor and the app's colors
 * take it.
 */

export const BUILTIN_THEMES: readonly BuiltinTheme[] = BUILTIN as unknown as BuiltinTheme[];

/** A theme you can pick. */
export interface ThemeInfo {
  /** What `workbench.colorTheme` holds for it. */
  name: string;
  label: string;
  kind: 'dark' | 'light';
  /** A high-contrast theme. */
  contrast: boolean;
  /** The extension it comes with, or null for one built into the editor. */
  extension: string | null;
  /** Three colors to draw it by: the editor's background, its text and the accent. */
  swatch: { bg: string; fg: string; accent: string };
}

/** The theme in use, everything you can pick, and your VS Code theme when Strukt offers it. */
export interface ThemeState {
  name: string;
  label: string;
  source: ThemeSource;
  kind: 'dark' | 'light';
  /** Whether the theme in use is installed. Not yet (offline, first start): the app's own dark colors. */
  installed: boolean;
  /** Its workbench colors, for the app's tokens. Empty when it isn't installed. */
  colors: ThemeColors;
  themes: ThemeInfo[];
  /** Your VS Code theme, offered while Strukt's default is in use. */
  offer: {
    name: string;
    /** The extension that brings it in VS Code, or null for a built-in theme. */
    extension: string | null;
    /** Already here: using it needs no install. */
    installed: boolean;
  } | null;
}

/** A theme extension on Open VSX. */
export interface ThemeExtension {
  id: string;
  name: string;
  publisher: string;
  description: string;
  version: string;
  downloads: number;
  /** Installed in Strukt's editor already. */
  installed: boolean;
}

export interface ThemeSearch {
  results: ThemeExtension[];
  /** Open VSX couldn't be reached or answered with an error. */
  error: string | null;
}

/** What Open VSX says about one extension, for the check before an install. */
export type ThemeExtensionLookup = (
  id: string,
) => Promise<{ found: true; name: string; theme: boolean } | { found: false } | null>;

export interface ThemeServiceOptions {
  store: UserDataStore;
  /** The editor server's extensions folder. */
  extensionsDir: string;
  /** Installs extensions in the editor server, from Open VSX (its only gallery). */
  install: (ids: string[]) => Promise<InstallOutcome>;
  /** Your VS Code setup, read for its theme (never changed). Leave out to offer nothing. */
  vscode?: VsCodePaths;
  /** Open VSX's API. Tests point it at a fake one. */
  openVsxApi?: string;
  /** How to call it. Tests can answer without a server. */
  fetch?: typeof fetch;
  now?: () => number;
}

export interface ThemeService {
  state(): ThemeState;
  /** Theme extensions on Open VSX; an empty query lists the most installed ones. */
  search(query: string): Promise<ThemeSearch>;
  /** Uses an installed theme for the app and every editor. */
  set(name: string, from?: 'vscode'): ThemeState;
  /**
   * Installs a theme extension from Open VSX. With `use`, applies that theme of it after (or
   * its only theme when it has one).
   */
  install(id: string, options?: { use?: string; from?: 'vscode' }): Promise<ThemeInstall>;
  /** You said no to your VS Code theme. */
  dismissOffer(): ThemeState;
}

export interface ThemeInstall {
  /** The themes the extension brought. */
  themes: ThemeInfo[];
  /** The theme now in use when the install applied one. */
  applied: string | null;
  state: ThemeState;
}

const toInfo = (
  theme: { name: string; label: string; uiTheme: UiTheme; extension: string | null },
  colors: ThemeColors,
): ThemeInfo => {
  const full = withBaseColors(colors, theme.uiTheme);
  const solid = (c: string | undefined) => (c ? c.slice(0, 7) : undefined);
  const light = isLightUiTheme(theme.uiTheme);
  return {
    name: theme.name,
    label: theme.label,
    kind: light ? 'light' : 'dark',
    contrast: theme.uiTheme.startsWith('hc-'),
    extension: theme.extension,
    swatch: {
      bg: solid(full['editor.background'])!,
      fg: solid(full['editor.foreground'] ?? full.foreground)!,
      accent:
        solid(full.focusBorder ?? full['button.background'] ?? full['activityBarBadge.background']) ??
        (light ? '#005fb8' : '#528bff'),
    },
  };
};

/** Finds a theme by the name in your settings: its id, then its label, then ignoring case. */
export function findTheme<T extends { name: string; label: string }>(
  themes: readonly T[],
  name: string,
): T | undefined {
  const wanted = migrateThemeName(name);
  return (
    themes.find((t) => t.name === wanted || t.name === name) ??
    themes.find((t) => t.label === wanted || t.label === name) ??
    themes.find(
      (t) => t.name.toLowerCase() === wanted.toLowerCase() || t.label.toLowerCase() === wanted.toLowerCase(),
    )
  );
}

const SEARCH_SIZE = 24;

export function createThemeService(options: ThemeServiceOptions): ThemeService {
  const { store } = options;
  const api = options.openVsxApi ?? OPEN_VSX_API;
  const now = options.now ?? Date.now;
  const get = options.fetch ?? fetch;

  type Entry = {
    name: string;
    label: string;
    uiTheme: UiTheme;
    extension: string | null;
    colors: () => ThemeColors;
  };
  const catalog = (): Entry[] => [
    ...BUILTIN_THEMES.map((t) => ({ ...t, extension: null, colors: () => t.colors })),
    ...installedThemes(options.extensionsDir).map((t: ThemeContribution) => ({
      ...t,
      colors: () => readThemeColors(t.file, options.extensionsDir),
    })),
  ];

  const vscodeTheme = (): string | null => {
    if (!options.vscode) return null;
    try {
      const value = readVsCodeSetup(options.vscode).settings.values[THEME_SETTING];
      return typeof value === 'string' && value.trim() ? value.trim() : null;
    } catch {
      return null;
    }
  };

  function state(): ThemeState {
    const record = store.themeRecord();
    const current = resolveTheme(store.settings()[THEME_SETTING], record);
    const entries = catalog();
    const themes = entries
      .map((e) => toInfo(e, e.colors()))
      .sort((a, b) => Number(!!a.extension) - Number(!!b.extension) || a.label.localeCompare(b.label));
    const using = findTheme(entries, current.name);
    const offered = themeOffer(current, vscodeTheme(), record);
    const offerHere = offered ? findTheme(entries, offered) : undefined;
    const colors = using ? withBaseColors(using.colors(), using.uiTheme) : {};
    return {
      name: current.name,
      label: using?.label ?? current.name,
      source: current.source,
      // Strukt's default is dark; so is an unknown theme until it installs.
      kind: using && isLightUiTheme(using.uiTheme) ? 'light' : 'dark',
      installed: !!using,
      colors,
      themes,
      offer: offered
        ? {
            name: offerHere?.name ?? offered,
            extension:
              offerHere?.extension ??
              (options.vscode ? vscodeThemeExtension(options.vscode.extensionsDir, offered) : null),
            installed: !!offerHere,
          }
        : null,
    };
  }

  function set(name: string, from?: 'vscode'): ThemeState {
    const theme = findTheme(catalog(), name);
    if (!theme) throw new Error(`${name} isn't installed. Search for it to install it from Open VSX.`);
    const before = store.themeRecord();
    // Written to your editor settings at the app level, which every space's editor reads.
    store.setSettings({ [THEME_SETTING]: theme.name });
    const record: ThemeRecord = {
      name: theme.name,
      source: from === 'vscode' ? 'imported' : 'chosen',
      at: now(),
      ...(before?.offerDismissed ? { offerDismissed: true } : {}),
    };
    store.recordTheme(record);
    return state();
  }

  async function lookup(id: string): ReturnType<ThemeExtensionLookup> {
    const [publisher, ...rest] = id.split('.');
    try {
      const response = await get(
        `${api}/${encodeURIComponent(publisher!)}/${encodeURIComponent(rest.join('.'))}`,
        {
          signal: AbortSignal.timeout(10_000),
          headers: { accept: 'application/json' },
        },
      );
      if (response.status === 404) return { found: false };
      if (!response.ok) return null;
      const body = (await response.json()) as { displayName?: unknown; name?: unknown; categories?: unknown };
      const categories = Array.isArray(body.categories) ? body.categories : [];
      return {
        found: true,
        name: typeof body.displayName === 'string' && body.displayName ? body.displayName : id,
        theme: categories.some((c) => typeof c === 'string' && /^themes$/i.test(c)),
      };
    } catch {
      return null;
    }
  }

  return {
    state,
    set,

    async search(query) {
      const installed = new Set(installedThemes(options.extensionsDir).map((t) => t.extension));
      const params = new URLSearchParams({
        category: 'Themes',
        size: String(SEARCH_SIZE),
        sortBy: query.trim() ? 'relevance' : 'downloadCount',
        sortOrder: 'desc',
      });
      if (query.trim()) params.set('query', query.trim().slice(0, 100));
      try {
        const response = await get(`${api}/-/search?${params.toString()}`, {
          signal: AbortSignal.timeout(10_000),
          headers: { accept: 'application/json' },
        });
        if (!response.ok) return { results: [], error: `Open VSX answered with HTTP ${response.status}.` };
        const body = (await response.json()) as { extensions?: unknown };
        const list = Array.isArray(body.extensions) ? (body.extensions as Record<string, unknown>[]) : [];
        const results: ThemeExtension[] = [];
        for (const e of list) {
          const namespace = typeof e.namespace === 'string' ? e.namespace : '';
          const name = typeof e.name === 'string' ? e.name : '';
          const id = `${namespace}.${name}`.toLowerCase();
          if (!isExtensionId(id)) continue;
          results.push({
            id,
            name: typeof e.displayName === 'string' && e.displayName.trim() ? e.displayName.trim() : name,
            publisher: namespace,
            description: typeof e.description === 'string' ? e.description.slice(0, 300) : '',
            version: typeof e.version === 'string' ? e.version : '',
            downloads: typeof e.downloadCount === 'number' ? e.downloadCount : 0,
            installed: installed.has(id),
          });
        }
        return { results, error: null };
      } catch {
        return { results: [], error: 'Open VSX can’t be reached. Check the connection and search again.' };
      }
    },

    async install(rawId, choice = {}) {
      const id = rawId.toLowerCase();
      if (!isExtensionId(id)) throw new Error('That is not an extension id.');
      const found = await lookup(id);
      if (found === null) throw new Error('Open VSX can’t be reached, so nothing was installed.');
      if (!found.found) throw new Error(`${id} isn’t on Open VSX, so it can’t be installed.`);
      if (!found.theme) throw new Error(`${found.name} isn’t a theme on Open VSX, so it wasn’t installed.`);
      const outcome = await options.install([id]);
      const failed = outcome.failed.find((f) => f.id === id);
      if (failed || !outcome.installed.includes(id))
        throw new Error(`${found.name} wasn’t installed. ${failed?.reason ?? ''}`.trim());
      const brought = installedThemes(options.extensionsDir).filter((t) => t.extension === id);
      const themes = brought.map((t) => toInfo(t, readThemeColors(t.file, options.extensionsDir)));
      const pick = choice.use
        ? findTheme(brought, choice.use)
        : brought.length === 1
          ? brought[0]
          : undefined;
      if (pick) return { themes, applied: pick.name, state: set(pick.name, choice.from) };
      return { themes, applied: null, state: state() };
    },

    dismissOffer() {
      const record = store.themeRecord();
      const current = resolveTheme(store.settings()[THEME_SETTING], record);
      store.recordTheme({
        ...(record ?? { name: current.name, source: current.source, at: now() }),
        offerDismissed: true,
      });
      return state();
    },
  };
}

/** Strukt's default theme's name, for the app when no engine is connected. */
export const DEFAULT_THEME_NAME: string = DEFAULT_LOOK.colorTheme;
