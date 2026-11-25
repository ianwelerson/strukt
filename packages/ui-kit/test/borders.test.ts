import { describe, expect, it } from 'vitest';
import {
  DARK_TOKENS,
  LIGHT_VSCODE_THEME,
  LINE_CONTRAST,
  LINE_SURFACES,
  contrast,
  ensureContrastToward,
  tokensFromVsCodeTheme,
  type VsCodeThemeColors,
} from '../src';

/** One Dark Pro Night Flat's own colors: flat, its borders almost the background's. */
const ONE_DARK_PRO_NIGHT_FLAT: VsCodeThemeColors = {
  'editor.background': '#16191d',
  'editor.foreground': '#abb2bf',
  'sideBar.background': '#16191d',
  'tab.activeBackground': '#23272e',
  'input.background': '#1d1f23',
  'input.border': '#1d1f23',
  'list.hoverBackground': '#2c313a',
  'list.activeSelectionBackground': '#2c313a',
  'editorGroup.border': '#181a1f',
  'widget.border': '#181a1f',
  descriptionForeground: '#abb2bf',
  focusBorder: '#3e4452',
  'button.background': '#404754',
};

/** VS Code's built-in Light+ (Light Modern) workbench colors. */
const LIGHT_PLUS: VsCodeThemeColors = {
  'editor.background': '#ffffff',
  'editor.foreground': '#3b3b3b',
  'sideBar.background': '#f8f8f8',
  'tab.activeBackground': '#ffffff',
  'input.background': '#ffffff',
  'input.border': '#cecece',
  'dropdown.border': '#cecece',
  'list.hoverBackground': '#f2f2f2',
  'editorGroup.border': '#e5e5e5',
  'panel.border': '#e5e5e5',
  'widget.border': '#e5e5e5',
  descriptionForeground: '#3b3b3b',
  focusBorder: '#005fb8',
  'button.background': '#005fb8',
  'button.foreground': '#ffffff',
};

const worst = (tokens: ReturnType<typeof tokensFromVsCodeTheme>, line: keyof typeof LINE_CONTRAST) =>
  Math.min(...LINE_SURFACES.map((s) => contrast(tokens[line], tokens[s])));

describe('border contrast', () => {
  it.each([
    ['the defaults', {}],
    ['One Dark Pro Night Flat', ONE_DARK_PRO_NIGHT_FLAT],
    ['Light+', LIGHT_PLUS],
    ['the light sample', LIGHT_VSCODE_THEME],
  ])('keeps every border at its minimum on every surface (%s)', (_name, theme) => {
    const tokens = tokensFromVsCodeTheme(theme);
    for (const line of ['line', 'line-2', 'line-3'] as const)
      expect(worst(tokens, line)).toBeGreaterThanOrEqual(LINE_CONTRAST[line]);
    // Fields and popovers stand out more than dividers.
    expect(worst(tokens, 'line-2')).toBeGreaterThan(worst(tokens, 'line'));
    expect(worst(tokens, 'line-3')).toBeGreaterThan(worst(tokens, 'line-2'));
  });

  it('ships defaults that already meet the minimums', () => {
    expect(tokensFromVsCodeTheme({}).line).toBe(DARK_TOKENS.line);
    expect(worst(DARK_TOKENS, 'line-2')).toBeGreaterThanOrEqual(LINE_CONTRAST['line-2']);
  });

  it('draws a faint border toward the text color, only as far as needed', () => {
    const fixed = ensureContrastToward('#18191c', '#b4bac5', ['#16191d', '#1c1f24'], 2);
    expect(contrast(fixed, '#1c1f24')).toBeGreaterThanOrEqual(2);
    expect(contrast(fixed, '#1c1f24')).toBeLessThan(2.2);
    expect(ensureContrastToward('#5c626f', '#b4bac5', ['#16191d'], 2)).toBe('#5c626f');
  });

  it('keeps a theme border that already shows', () => {
    expect(tokensFromVsCodeTheme({ ...LIGHT_PLUS, 'input.border': '#8a8a8a' })['line-2']).toBe('#8a8a8a');
  });
});
