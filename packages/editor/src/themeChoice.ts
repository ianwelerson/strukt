/**
 * Which color theme Strukt uses, and why (ADR 0036). One theme for the app and every editor:
 * it lives in your editor settings (`workbench.colorTheme` at the app level), and a small
 * record next to them says where it came from. Browser-safe: no Node imports.
 */
import { DEFAULT_LOOK } from './workbench';

/** Where the theme came from: Strukt's default, your VS Code setup, or you. */
export type ThemeSource = 'default' | 'imported' | 'chosen';

/** Kept in `editor/user/theme.json`. */
export interface ThemeRecord {
  /** The `workbench.colorTheme` value this record is about. */
  name: string;
  source: ThemeSource;
  at: number;
  /** You said no to using your VS Code theme. It isn't offered again. */
  offerDismissed?: boolean;
}

/** The settings key every editor reads its theme from. */
export const THEME_SETTING = 'workbench.colorTheme';

/**
 * Older names VS Code still accepts for its built-in themes, as the workbench migrates them.
 * A VS Code setup from before the rename names them this way.
 */
const LEGACY_NAMES: Readonly<Record<string, string>> = {
  'Default Dark Modern': 'Dark Modern',
  'Default Light Modern': 'Light Modern',
  'Default Dark+': 'Dark+',
  'Default Light+': 'Light+',
};

export const migrateThemeName = (name: string): string => LEGACY_NAMES[name] ?? name;

/**
 * The theme in use and where it came from. Your choice wins over the VS Code import, and both
 * win over the default:
 *
 * - no theme in your settings: the default (One Dark Pro Night Flat)
 * - the record names the theme in your settings: the record's source
 * - the default's name with no record: the default (Strukt set it up)
 * - anything else: you set it yourself (in an editor's settings, say), so it is yours
 */
export function resolveTheme(
  settingsValue: unknown,
  record: ThemeRecord | null,
): { name: string; source: ThemeSource } {
  const name = typeof settingsValue === 'string' && settingsValue.trim() ? settingsValue.trim() : null;
  if (!name) return { name: DEFAULT_LOOK.colorTheme, source: 'default' };
  if (record && record.name === name) return { name, source: record.source };
  if (name === DEFAULT_LOOK.colorTheme) return { name, source: 'default' };
  return { name, source: 'chosen' };
}

/**
 * Whether to offer your VS Code theme: only while Strukt's default is in use, you haven't said
 * no, and VS Code's theme is another one.
 */
export function themeOffer(
  current: { name: string; source: ThemeSource },
  vscodeTheme: string | null | undefined,
  record: ThemeRecord | null,
): string | null {
  if (current.source !== 'default' || record?.offerDismissed || !vscodeTheme) return null;
  return migrateThemeName(vscodeTheme) === migrateThemeName(current.name) ? null : vscodeTheme;
}
