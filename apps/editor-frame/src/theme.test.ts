import { describe, expect, it } from 'vitest';
import { THEME_KEYS, themeColors, toHex } from './theme';

describe('theme bridge (frame side)', () => {
  it('reads every color the app tokens use', () => {
    expect(THEME_KEYS).toContain('editor.background');
    expect(THEME_KEYS).toContain('button.background');
    expect(new Set(THEME_KEYS).size).toBe(THEME_KEYS.length);
  });

  it('writes colors as hex, keeping alpha only when translucent', () => {
    expect(toHex({ r: 22, g: 25, b: 29, a: 1 })).toBe('#16191d');
    expect(toHex({ r: 255, g: 0, b: 0, a: 0.5 })).toBe('#ff000080');
    expect(toHex({ r: 300, g: -1, b: 0.4, a: 1 })).toBe('#ff0000');
  });

  // VS Code 1.142.0, src/vs/base/test/common/color.test.ts: `#CFA8` is rgba(204, 255, 170,
  // 0.533), and `formatHexA` writes alpha as Math.round(a * 255).
  it('writes alpha the way VS Code formats it', () => {
    expect(toHex({ r: 204, g: 255, b: 170, a: 0.533 })).toBe('#ccffaa88');
    expect(toHex({ r: 0, g: 0, b: 0, a: 0 })).toBe('#00000000');
    expect(toHex({ r: 1, g: 2, b: 3, a: 0.999 })).toBe('#010203ff');
  });

  it('skips colors the theme leaves out', () => {
    const colors = themeColors((key) =>
      key === 'editor.background' ? { r: 0, g: 0, b: 0, a: 1 } : undefined,
    );
    expect(colors).toEqual({ 'editor.background': '#000000' });
  });
});
