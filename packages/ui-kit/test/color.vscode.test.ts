/**
 * The theme bridge's color helpers against VS Code's color scenarios.
 *
 * Ported from VS Code 1.142.0 (commit d956e8a6ac5d904486557eea07e1d6bd62a4d36f),
 * src/vs/base/test/common/color.test.ts (relative luminance, `parseHex`, contrast ratios),
 * adapted to Strukt's helpers: they take hex strings and nudge colors their own way, so the
 * contrast cases check the ratio is met, not VS Code's exact color.
 */
import { describe, expect, it } from 'vitest';
import { contrast, ensureContrast, luminance, parseHex, tokensFromVsCodeTheme } from '../src';

describe('relative luminance (VS Code Color#getRelativeLuminance)', () => {
  it('matches VS Code to four places', () => {
    const cases: [string, number][] = [
      ['#000000', 0],
      ['#ffffff', 1],
      ['#ff0000', 0.2126],
      ['#00ff00', 0.7152],
      ['#0000ff', 0.0722],
      ['#ffff00', 0.9278],
      ['#00ffff', 0.7874],
      ['#ff00ff', 0.2848],
      ['#c0c0c0', 0.5271],
      ['#808080', 0.2159],
      ['#800000', 0.0459],
      ['#808000', 0.2003],
      ['#008000', 0.1544],
      ['#800080', 0.0615],
      ['#008080', 0.17],
      ['#000080', 0.0156],
    ];
    for (const [hex, want] of cases) expect(Number(luminance(hex).toFixed(4)), hex).toBe(want);
  });
});

describe('parseHex (VS Code Color.Format.CSS.parseHex)', () => {
  it('reads six, three and four digits in any case', () => {
    const cases: [string, [number, number, number]][] = [
      ['#000000', [0, 0, 0]],
      ['#FFFFFF', [255, 255, 255]],
      ['#FF0000', [255, 0, 0]],
      ['#C0C0C0', [192, 192, 192]],
      ['#010203', [1, 2, 3]],
      ['#0a0A0a', [10, 10, 10]],
      ['#a0A0a0', [160, 160, 160]],
      ['#CFA', [204, 255, 170]],
      // Four digits carry alpha, which the bridge leaves out.
      ['#CFA8', [204, 255, 170]],
      ['#ff000080', [255, 0, 0]],
    ];
    for (const [hex, [r, g, b]] of cases) expect(parseHex(hex), hex).toEqual({ r, g, b });
  });

  it('refuses what is not a color', () => {
    for (const hex of ['', '#', '#0102030', '#01020', '#010203040'])
      expect(() => parseHex(hex), hex).toThrow('Not a hex color');
    // VS Code reads these leniently; the bridge refuses them instead of guessing.
    for (const hex of ['#FFFFG0', '#-FFF00']) expect(() => parseHex(hex), hex).toThrow('Not a hex color');
  });
});

describe('contrast (VS Code Color#ensureConstrast)', () => {
  it('leaves a color that already meets the ratio alone', () => {
    for (const ratio of [1, 2, 3]) expect(ensureContrast('#606060', '#000000', ratio)).toBe('#606060');
    for (const ratio of [1, 2, 3, 4, 5, 6])
      expect(ensureContrast('#606060', '#ffffff', ratio)).toBe('#606060');
  });

  it('moves a color until it meets the ratio, on black and on white', () => {
    for (let ratio = 4; ratio <= 21; ratio++) {
      const light = ensureContrast('#606060', '#000000', ratio);
      expect(contrast(light, '#000000') >= ratio - 1e-9 || light === '#ffffff', `${ratio} on black`).toBe(
        true,
      );
      expect(luminance(light)).toBeGreaterThan(luminance('#606060'));
    }
    for (let ratio = 7; ratio <= 21; ratio++) {
      const dark = ensureContrast('#606060', '#ffffff', ratio);
      expect(contrast(dark, '#ffffff') >= ratio - 1e-9 || dark === '#000000', `${ratio} on white`).toBe(true);
      expect(luminance(dark)).toBeLessThan(luminance('#606060'));
    }
    expect(ensureContrast('#606060', '#000000', 21)).toBe('#ffffff');
    expect(ensureContrast('#606060', '#ffffff', 21)).toBe('#000000');
  });

  it('keeps theme text readable on the Abyss theme background', () => {
    // VS Code's Abyss case: a dark red on a near-black navy.
    const tokens = tokensFromVsCodeTheme({ 'editor.background': '#000c18', 'editor.foreground': '#770811' });
    expect(contrast(tokens.fg, tokens.bg)).toBeGreaterThanOrEqual(4.5);
  });
});
