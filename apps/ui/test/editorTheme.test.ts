import { tokensFromVsCodeTheme } from '@strukt/ui-kit';
import { afterEach, describe, expect, it } from 'vitest';
import {
  applyEditorTheme,
  applyThemeState,
  parseThemeMessage,
  savedThemeName,
  restoreEditorTheme,
  savedEditorTheme,
  themeTypeOf,
} from '../src/editorTheme';

afterEach(() => {
  localStorage.clear();
  document.documentElement.removeAttribute('style');
});

const light = {
  'editor.background': '#ffffff',
  'editor.foreground': '#1f1f1f',
  'button.background': '#005fb8',
};

describe('theme bridge (app side)', () => {
  it('accepts theme colors and a font list, and drops anything else', () => {
    expect(
      parseThemeMessage({
        type: 'strukt-editor-theme',
        colors: { ...light, 'bad key;': '#000000', 'x.y': 'red', 'z.w': 'url(evil)' },
        codeFont: "'JetBrains Mono', Menlo",
      }),
    ).toEqual({ colors: light, codeFont: "'JetBrains Mono', Menlo" });
    expect(
      parseThemeMessage({ type: 'strukt-editor-theme', colors: light, codeFont: 'a; } body { color: red' }),
    ).toEqual({ colors: light });
    expect(parseThemeMessage({ type: 'strukt-editor-theme', colors: {} })).toBeUndefined();
    expect(parseThemeMessage({ type: 'other', colors: light })).toBeUndefined();
    expect(parseThemeMessage(null)).toBeUndefined();
  });

  it("applies the workbench theme to the app's tokens and remembers it", () => {
    applyEditorTheme({ colors: light, codeFont: 'Fira Code' });
    const root = document.documentElement;
    const expected = tokensFromVsCodeTheme(light);
    expect(root.style.getPropertyValue('--bg')).toBe(expected.bg);
    expect(root.dataset.theme).toBe('light');
    expect(root.style.getPropertyValue('--font-mono')).toBe('Fira Code, monospace');

    root.removeAttribute('style');
    delete root.dataset.theme;
    restoreEditorTheme();
    expect(root.style.getPropertyValue('--bg')).toBe(expected.bg);
    expect(root.dataset.theme).toBe('light');
  });

  it('ignores a saved theme it cannot read', () => {
    localStorage.setItem('strukt.editorTheme', '{broken');
    restoreEditorTheme();
    expect(document.documentElement.style.getPropertyValue('--bg')).toBe('');
  });
});

describe('the theme a new editor starts in', () => {
  it('is the last editor theme, dark or light by its editor background', () => {
    localStorage.clear();
    expect(savedEditorTheme()).toBeUndefined();
    applyEditorTheme({ colors: { 'editor.background': '#16191d', 'editor.foreground': '#abb2bf' } });
    expect(savedEditorTheme()).toEqual({
      type: 'dark',
      colors: { 'editor.background': '#16191d', 'editor.foreground': '#abb2bf' },
    });
    expect(themeTypeOf('#ffffff')).toBe('light');
    expect(themeTypeOf('#1f1f1f')).toBe('dark');
    localStorage.clear();
  });
});

describe('the theme the engine says is in use', () => {
  const root = document.documentElement;

  it('applies a picked theme by its colors and remembers its name', () => {
    applyThemeState({ name: 'Light Modern', installed: true, colors: light });
    expect(root.dataset.theme).toBe('light');
    expect(root.style.getPropertyValue('--bg')).toBe(tokensFromVsCodeTheme(light).bg);
    expect(savedThemeName()).toBe('Light Modern');
  });

  it('keeps the exact colors an editor shared for the same theme', () => {
    const exact = { 'editor.background': '#fefefe', 'editor.foreground': '#111111' };
    applyEditorTheme({ colors: exact, name: 'Light Modern', codeFont: 'Fira Code' });
    applyThemeState({ name: 'Light Modern', installed: true, colors: light });
    expect(root.style.getPropertyValue('--bg')).toBe('#fefefe');
    // A different theme replaces them, and the editor's font stays known.
    applyThemeState({ name: 'Dark Modern', installed: true, colors: { 'editor.background': '#1f1f1f' } });
    expect(root.dataset.theme).toBe('dark');
    expect(savedThemeName()).toBe('Dark Modern');
    expect(JSON.parse(localStorage.getItem('strukt.editorTheme')!).codeFont).toBe('Fira Code');
  });

  it("falls back to the app's own colors while the theme isn't installed", () => {
    applyThemeState({ name: 'Light Modern', installed: true, colors: light });
    applyThemeState({ name: 'One Dark Pro Night Flat', installed: false, colors: {} });
    expect(root.style.getPropertyValue('--bg')).toBe('');
    expect(root.dataset.theme).toBeUndefined();
    expect(savedThemeName()).toBeUndefined();
  });

  it('takes the theme name from an editor message, and drops a bad one', () => {
    expect(
      parseThemeMessage({ type: 'strukt-editor-theme', colors: light, name: 'Light Modern' })?.name,
    ).toBe('Light Modern');
    expect(
      parseThemeMessage({ type: 'strukt-editor-theme', colors: light, name: '<b>x</b>' })?.name,
    ).toBeUndefined();
  });
});
