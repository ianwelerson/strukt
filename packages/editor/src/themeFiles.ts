import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { parse, type ParseError } from 'jsonc-parser';

/**
 * Reading color themes from extension folders, the way the workbench finds them: each
 * extension's `contributes.themes`, and each theme file's `colors`, following `include`.
 */

/** VS Code's base themes: dark, light and the two high-contrast ones. */
export type UiTheme = 'vs' | 'vs-dark' | 'hc-black' | 'hc-light';

/** A color theme an extension contributes. */
export interface ThemeContribution {
  /** What `workbench.colorTheme` holds for it: its id, or its label when it has none. */
  name: string;
  label: string;
  uiTheme: UiTheme;
  /** The theme file. */
  file: string;
  /** The extension it comes with (`publisher.name`, lowercase), or null for a built-in one. */
  extension: string | null;
}

/** A theme's workbench colors, lowercase `#rrggbb` or `#rrggbbaa`. */
export type ThemeColors = Record<string, string>;

const MAX_FILE = 2_000_000;
const UI_THEMES = new Set<UiTheme>(['vs', 'vs-dark', 'hc-black', 'hc-light']);

/** The colors VS Code falls back to for a theme that doesn't set them. */
const BASE_COLORS: Record<UiTheme, { 'editor.background': string; 'editor.foreground': string }> = {
  'vs-dark': { 'editor.background': '#1e1e1e', 'editor.foreground': '#d4d4d4' },
  vs: { 'editor.background': '#ffffff', 'editor.foreground': '#000000' },
  'hc-black': { 'editor.background': '#000000', 'editor.foreground': '#ffffff' },
  'hc-light': { 'editor.background': '#ffffff', 'editor.foreground': '#292929' },
};

export const isLightUiTheme = (ui: UiTheme): boolean => ui === 'vs' || ui === 'hc-light';

/** `#abc`, `#abcd`, `#aabbcc` or `#aabbccdd` as lowercase `#rrggbb` (or `#rrggbbaa`). */
export function normalizeColor(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const hex = value.trim().toLowerCase();
  if (/^#[0-9a-f]{6}([0-9a-f]{2})?$/.test(hex))
    return hex.endsWith('ff') && hex.length === 9 ? hex.slice(0, 7) : hex;
  if (/^#[0-9a-f]{3,4}$/.test(hex)) return normalizeColor(`#${[...hex.slice(1)].map((c) => c + c).join('')}`);
  return undefined;
}

const readJsonc = (file: string): unknown => {
  try {
    if (statSync(file).size > MAX_FILE) return undefined;
    const errors: ParseError[] = [];
    return parse(readFileSync(file, 'utf8'), errors, { allowTrailingComma: true, disallowComments: false });
  } catch {
    return undefined;
  }
};

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const inside = (root: string, file: string) =>
  file === root || file.startsWith(root.endsWith(sep) ? root : root + sep);

/**
 * A theme file's colors, with what it `include`s underneath. Only JSON themes carry workbench
 * colors (a `.tmTheme` has none). Nothing outside `root` (its extension) is read.
 */
export function readThemeColors(file: string, root: string = dirname(file), depth = 0): ThemeColors {
  const path = resolve(file);
  if (depth > 5 || !inside(resolve(root), path) || !path.toLowerCase().endsWith('.json')) return {};
  const value = readJsonc(path);
  if (!isObject(value)) return {};
  const base =
    typeof value.include === 'string'
      ? readThemeColors(resolve(dirname(path), value.include), root, depth + 1)
      : {};
  const own: ThemeColors = {};
  if (isObject(value.colors))
    for (const [key, color] of Object.entries(value.colors)) {
      const hex = normalizeColor(color);
      if (hex && key.length <= 80) own[key] = hex;
    }
  return { ...base, ...own };
}

/** A theme's colors with the editor's background and text always there. */
export function withBaseColors(colors: ThemeColors, uiTheme: UiTheme): ThemeColors {
  return { ...BASE_COLORS[uiTheme], ...colors };
}

/** `%key%` labels come from the extension's `package.nls.json`. */
function localize(value: unknown, nls: Record<string, unknown>): string | undefined {
  if (typeof value !== 'string') return undefined;
  const m = /^%(.+)%$/.exec(value);
  if (!m) return value;
  const text = nls[m[1]!];
  if (typeof text === 'string') return text;
  return isObject(text) && typeof text.message === 'string' ? text.message : undefined;
}

/**
 * The color themes an extension folder contributes. `locate` maps a theme's declared path to
 * the file (built-in packages keep their files in another layout).
 */
export function themesOfExtension(
  dir: string,
  extension: string | null,
  locate: (declared: string) => string = (declared) => resolve(dir, declared),
): ThemeContribution[] {
  const manifest = readJsonc(join(dir, 'package.json'));
  if (!isObject(manifest) || !isObject(manifest.contributes)) return [];
  const list = manifest.contributes.themes;
  if (!Array.isArray(list)) return [];
  const nlsValue = readJsonc(join(dir, 'package.nls.json'));
  const nls = isObject(nlsValue) ? nlsValue : {};
  const out: ThemeContribution[] = [];
  for (const entry of list) {
    if (!isObject(entry) || typeof entry.path !== 'string') continue;
    const uiTheme = UI_THEMES.has(entry.uiTheme as UiTheme) ? (entry.uiTheme as UiTheme) : 'vs-dark';
    const label = localize(entry.label, nls) ?? basename(entry.path).replace(/\.json$/i, '');
    const id = typeof entry.id === 'string' && entry.id.trim() ? entry.id.trim() : undefined;
    out.push({ name: id ?? label, label, uiTheme, file: locate(entry.path), extension });
  }
  return out;
}

/**
 * The color themes installed in the editor server's extensions folder, from its
 * `extensions.json` (what the server itself reads).
 */
export function installedThemes(extensionsDir: string): ThemeContribution[] {
  const list = readJsonc(join(extensionsDir, 'extensions.json'));
  if (!Array.isArray(list)) return [];
  const out: ThemeContribution[] = [];
  for (const entry of list) {
    if (!isObject(entry) || !isObject(entry.identifier) || typeof entry.identifier.id !== 'string') continue;
    const folder = typeof entry.relativeLocation === 'string' ? entry.relativeLocation : null;
    if (!folder || folder.includes('/') || folder.includes('..')) continue;
    const dir = join(extensionsDir, folder);
    if (!existsSync(dir)) continue;
    out.push(...themesOfExtension(dir, entry.identifier.id.toLowerCase()));
  }
  return out;
}

/**
 * The extension in a VS Code extensions folder that contributes a theme, by its name. Only
 * reads the folder's manifests.
 */
export function vscodeThemeExtension(extensionsDir: string, name: string): string | null {
  if (!existsSync(extensionsDir)) return null;
  let names: string[];
  try {
    names = readdirSync(extensionsDir);
  } catch {
    return null;
  }
  for (const folder of names) {
    const m = /^([a-z0-9][a-z0-9-]*\.[a-z0-9][a-z0-9._-]*?)-\d+\.\d+\.\d+/i.exec(folder);
    if (!m || folder.endsWith('.vsctmp')) continue;
    const found = themesOfExtension(join(extensionsDir, folder), m[1]!.toLowerCase()).find(
      (t) => t.name === name || t.label === name,
    );
    if (found) return found.extension;
  }
  return null;
}

/** A built-in theme as Strukt keeps it: the editor bundles these, so there is no file to read. */
export interface BuiltinTheme {
  name: string;
  label: string;
  uiTheme: UiTheme;
  colors: ThemeColors;
}

/**
 * The editor's built-in themes, read from the theme package the editor frame bundles (its files
 * sit next to its manifest). `pnpm --filter @strukt/editor themes:generate` writes them to
 * `builtinThemes.json`; a test fails when that is out of date.
 */
export function builtinThemesFrom(resourcesDir: string): BuiltinTheme[] {
  return themesOfExtension(resourcesDir, null, (declared) => join(resourcesDir, basename(declared))).map(
    (t) => ({
      name: t.name,
      label: t.label,
      uiTheme: t.uiTheme,
      colors: Object.fromEntries(
        Object.entries(readThemeColors(t.file, resourcesDir)).sort(([a], [b]) => a.localeCompare(b)),
      ),
    }),
  );
}
