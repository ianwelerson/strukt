import { describe, expect, it } from 'vitest';
import {
  applyTokens,
  contrast,
  isDark,
  LINE_CONTRAST,
  LINE_SURFACES,
  luminance,
  MIN_ACCENT_CONTRAST,
  MIN_LINE_CONTRAST,
  tokensFromVsCodeTheme,
  worstContrast,
  type VsCodeThemeColors,
} from '../src';

// One theme for the app and every editor (ADR 0036): whichever theme you pick, light or dark,
// the app's tokens come from it. Colors from the editor's built-in Dark Modern and Light Modern.
const DARK: VsCodeThemeColors = {
  'editor.background': '#1f1f1f',
  'editor.foreground': '#cccccc',
  'sideBar.background': '#181818',
  'editorGroup.border': '#ffffff17',
  'input.background': '#313131',
  'input.border': '#3c3c3c',
  focusBorder: '#0078d4',
  'button.background': '#0078d4',
  'button.foreground': '#ffffff',
  descriptionForeground: '#9d9d9d',
  'tab.activeBackground': '#1f1f1f',
  'tab.inactiveBackground': '#181818',
  'editorGroupHeader.tabsBackground': '#181818',
};
const LIGHT: VsCodeThemeColors = {
  'editor.background': '#ffffff',
  'editor.foreground': '#3b3b3b',
  'sideBar.background': '#f8f8f8',
  'editorGroup.border': '#e5e5e5',
  'input.background': '#ffffff',
  'input.border': '#cecece',
  focusBorder: '#005fb8',
  'button.background': '#005fb8',
  'button.foreground': '#ffffff',
  descriptionForeground: '#3b3b3b',
  'tab.activeBackground': '#ffffff',
  'tab.inactiveBackground': '#f8f8f8',
  'editorGroupHeader.tabsBackground': '#f8f8f8',
};

describe.each([
  ['dark', DARK],
  ['light', LIGHT],
] as const)('tokens from a %s theme', (kind, colors) => {
  const tokens = tokensFromVsCodeTheme(colors);

  it('keeps the theme’s own background, text and accent', () => {
    expect(tokens.bg).toBe(colors['editor.background']);
    expect(tokens.fg).toBe(colors['editor.foreground']);
    expect(tokens.accent).toBe(colors.focusBorder);
    expect(isDark(tokens.bg)).toBe(kind === 'dark');
  });

  it('raises surfaces toward the text and sinks the sidebar away from it', () => {
    const towardText = (c: string) =>
      kind === 'dark' ? luminance(c) > luminance(tokens.bg) : luminance(c) < luminance(tokens.bg);
    expect(towardText(tokens.raised)).toBe(true);
    expect(towardText(tokens.hover)).toBe(true);
    expect(towardText(tokens.sel)).toBe(true);
    expect(tokens.nav).toBe(colors['sideBar.background']);
  });

  it('meets AA for text, shows its dividers and its accent', () => {
    for (const text of ['fg', 'fg-hi', 'fg-lo'] as const)
      expect(worstContrast(tokens, text)).toBeGreaterThanOrEqual(4.5);
    // Through the one place borders are derived: readable on every surface they sit on.
    for (const line of ['line', 'line-2', 'line-3'] as const) {
      expect(contrast(tokens[line], tokens.bg)).toBeGreaterThanOrEqual(MIN_LINE_CONTRAST);
      for (const surface of LINE_SURFACES)
        expect(contrast(tokens[line], tokens[surface])).toBeGreaterThanOrEqual(LINE_CONTRAST[line] - 0.01);
    }
    expect(contrast(tokens.accent, tokens.bg)).toBeGreaterThanOrEqual(MIN_ACCENT_CONTRAST);
    expect(contrast(tokens['on-accent'], tokens['accent-2'])).toBeGreaterThanOrEqual(4.5);
  });

  it('marks the page dark or light for the rest of the app', () => {
    const el = document.createElement('div');
    applyTokens(tokens, el);
    expect(el.dataset.theme).toBe(kind);
    expect(el.style.getPropertyValue('--bg')).toBe(tokens.bg);
  });
});

describe('a theme with only its background', () => {
  it('derives everything else, dark or light', () => {
    for (const bg of ['#002b36', '#fdf6e3']) {
      const tokens = tokensFromVsCodeTheme({ 'editor.background': bg });
      expect(tokens.bg).toBe(bg);
      expect(worstContrast(tokens, 'fg')).toBeGreaterThanOrEqual(4.5);
      expect(Object.values(tokens).every((v) => /^#[0-9a-f]{6}$/.test(v))).toBe(true);
    }
  });
});
