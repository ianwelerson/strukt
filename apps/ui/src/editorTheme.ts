import { applyTokens, tokensFromVsCodeTheme, type VsCodeThemeColors } from '@strukt/ui-kit';

/**
 * The theme bridge, app side (ADR 0036): one theme for the app and every editor. Its colors
 * come from the engine (Settings › Appearance, at start) or from the editor on screen, drive the
 * app's tokens, and are remembered so the next start opens in the same colors.
 */
export interface EditorTheme {
  colors: Record<string, string>;
  codeFont?: string;
  /** The theme's name as your editor settings hold it. */
  name?: string;
}

const KEY = 'strukt.editorTheme';
const HEX = /^#[0-9a-f]{6}([0-9a-f]{2})?$/i;
const COLOR_KEY = /^[A-Za-z0-9.]{1,80}$/;
// A font-family list: names, quotes, commas and spaces only.
const FONT = /^[\w\s,'"-]{1,200}$/;
// A theme's name: letters, digits, spaces and common punctuation.
const NAME = /^[\p{L}\p{N} ._()+&'!#,:/-]{1,200}$/u;

/** Validates a message from an editor frame. Anything unexpected is dropped. */
export function parseThemeMessage(data: unknown): EditorTheme | undefined {
  if (typeof data !== 'object' || data === null) return undefined;
  const message = data as Record<string, unknown>;
  if (message.type !== 'strukt-editor-theme') return undefined;
  if (typeof message.colors !== 'object' || message.colors === null) return undefined;
  const colors: Record<string, string> = {};
  for (const [key, value] of Object.entries(message.colors as Record<string, unknown>)) {
    if (COLOR_KEY.test(key) && typeof value === 'string' && HEX.test(value)) colors[key] = value;
  }
  if (!Object.keys(colors).length) return undefined;
  const codeFont =
    typeof message.codeFont === 'string' && FONT.test(message.codeFont) ? message.codeFont : undefined;
  const name = typeof message.name === 'string' && NAME.test(message.name) ? message.name : undefined;
  return { colors, ...(codeFont ? { codeFont } : {}), ...(name ? { name } : {}) };
}

export function applyEditorTheme(theme: EditorTheme, el: HTMLElement = document.documentElement): void {
  applyTokens(tokensFromVsCodeTheme(theme.colors as VsCodeThemeColors), el);
  if (theme.codeFont) el.style.setProperty('--font-mono', `${theme.codeFont}, monospace`);
  // The font comes from the editor; a theme from the engine keeps the one already known.
  const keep = theme.codeFont ? undefined : readSaved()?.codeFont;
  try {
    localStorage.setItem(KEY, JSON.stringify(keep ? { ...theme, codeFont: keep } : theme));
  } catch {
    // Private windows and blocked storage: the theme still applies for this session.
  }
}

/** What the engine says about the theme (`editor.theme`), as far as the app's colors need it. */
export interface ThemeStateColors {
  name: string;
  installed: boolean;
  colors: Record<string, string>;
}

/**
 * Applies the theme the engine says is in use. The colors an editor shared for the same theme
 * are exact (the workbench resolved them), so those stay; a theme that isn't installed yet
 * leaves the app in its own default colors.
 */
export function applyThemeState(state: ThemeStateColors, el: HTMLElement = document.documentElement): void {
  const saved = readSaved();
  if (saved?.name === state.name && Object.keys(saved.colors).length) {
    applyEditorTheme(saved, el);
    return;
  }
  if (!state.installed || !Object.keys(state.colors).length) {
    for (const name of [...el.style])
      if (name.startsWith('--') && name !== '--font-mono') el.style.removeProperty(name);
    delete el.dataset.theme;
    try {
      localStorage.removeItem(KEY);
    } catch {
      // Nothing saved to forget.
    }
    return;
  }
  applyEditorTheme({ colors: state.colors, name: state.name }, el);
}

/** The theme's name the app last used, for Settings when no engine is connected. */
export function savedThemeName(): string | undefined {
  return readSaved()?.name;
}

function readSaved(): EditorTheme | undefined {
  let saved: unknown;
  try {
    saved = JSON.parse(localStorage.getItem(KEY) ?? 'null');
  } catch {
    return undefined;
  }
  return parseThemeMessage(saved && { ...(saved as object), type: 'strukt-editor-theme' });
}

/** Dark or light, from a background color (`#rrggbb`). */
export const themeTypeOf = (background: string): 'dark' | 'light' =>
  luminance(background.slice(0, 7)) < 0.4 ? 'dark' : 'light';

/** Relative luminance of `#rrggbb`, 0 (black) to 1 (white). */
function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

/**
 * The last editor theme, for a new frame to start in: its colors and whether it is dark (from
 * its editor background). Undefined before any editor has shared one.
 */
export function savedEditorTheme(): { type: 'dark' | 'light'; colors: Record<string, string> } | undefined {
  const theme = readSaved();
  const bg = theme?.colors['editor.background'];
  if (!theme || !bg) return undefined;
  return { type: themeTypeOf(bg), colors: theme.colors };
}

/** Applies the last editor theme, if one was saved. */
export function restoreEditorTheme(el: HTMLElement = document.documentElement): void {
  const theme = readSaved();
  if (theme) applyEditorTheme(theme, el);
}
