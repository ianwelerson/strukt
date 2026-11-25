import { describe, expect, it } from 'vitest';
import {
  COLOR_TOKENS,
  DARK_TOKENS,
  LIGHT_VSCODE_THEME,
  contrast,
  ensureContrast,
  mix,
  parseHex,
  tokensFromVsCodeTheme,
  worstContrast,
} from '../src';

describe('color helpers', () => {
  it('parses short, long and alpha hex', () => {
    expect(parseHex('#fff')).toEqual({ r: 255, g: 255, b: 255 });
    expect(parseHex('#16191d')).toEqual({ r: 22, g: 25, b: 29 });
    expect(parseHex('#16191dcc')).toEqual({ r: 22, g: 25, b: 29 });
    expect(() => parseHex('blue')).toThrow();
  });

  it('computes WCAG contrast', () => {
    expect(contrast('#000000', '#ffffff')).toBeCloseTo(21, 0);
    expect(contrast('#777777', '#777777')).toBeCloseTo(1, 5);
  });

  it('mixes colors', () => {
    expect(mix('#000000', '#ffffff', 0.5)).toBe('#808080');
  });

  it('raises contrast only as much as needed', () => {
    const fixed = ensureContrast('#3a3f47', '#16191d', 4.5);
    expect(contrast(fixed, '#16191d')).toBeGreaterThanOrEqual(4.5);
    expect(ensureContrast('#ffffff', '#16191d', 4.5)).toBe('#ffffff');
  });
});

describe('theme bridge', () => {
  it('returns the mock defaults with no theme', () => {
    expect(tokensFromVsCodeTheme()).toEqual(DARK_TOKENS);
  });

  it('defines every token for a light theme', () => {
    const light = tokensFromVsCodeTheme(LIGHT_VSCODE_THEME);
    for (const t of COLOR_TOKENS) expect(light[t]).toMatch(/^#[0-9a-f]{6}$/);
    expect(light.bg).toBe('#ffffff');
    expect(light.nav).toBe('#f8f8f8');
  });

  it.each([
    ['dark', {}],
    ['light', LIGHT_VSCODE_THEME],
    [
      'low-contrast custom',
      { 'editor.background': '#202020', 'editor.foreground': '#555555', descriptionForeground: '#3a3a3a' },
    ],
  ])('keeps text at AA on every surface (%s)', (_name, theme) => {
    const tokens = tokensFromVsCodeTheme(theme);
    for (const text of ['fg', 'fg-hi', 'fg-lo'] as const)
      expect(worstContrast(tokens, text)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(tokens['on-accent'], tokens['accent-2'])).toBeGreaterThanOrEqual(4.5);
  });

  it('ignores translucent colors and derives them instead', () => {
    const tokens = tokensFromVsCodeTheme({
      'editor.background': '#1e1e1e',
      'list.hoverBackground': '#ffffff10',
    });
    expect(tokens.hover).not.toBe('#ffffff');
  });
});
