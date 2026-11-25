import { describe, expect, it } from 'vitest';
import {
  DARK_TOKENS,
  MIN_ACCENT_CONTRAST,
  MIN_LINE_CONTRAST,
  WORKBENCH_FROM_TOKENS,
  contrast,
  mix,
  tokensFromVsCodeTheme,
  workbenchColors,
} from '../src';

// One Dark Pro Night Flat draws its borders in (nearly) the background's color and its focus
// border in grey, so the editor showed no dividers and a grey tab accent.
const FLAT = {
  'editor.background': '#16191d',
  'sideBar.background': '#16191d',
  'editorGroup.border': '#181a1f',
  'panel.border': '#181a1f',
  focusBorder: '#3e4452',
  'tab.activeBackground': '#23272e',
  'tab.inactiveBackground': '#16191d',
  'editorGroupHeader.tabsBackground': '#16191d',
  'tab.activeForeground': '#d7dae0',
  'tab.inactiveForeground': '#ffffff80',
  'tab.activeBorder': '#b4b4b4',
};

describe('theme bridge: dividers and tabs', () => {
  it('keeps dividers visible when a flat theme hides its borders', () => {
    const tokens = tokensFromVsCodeTheme(FLAT);
    for (const line of ['line', 'line-2', 'line-3'] as const)
      expect(contrast(tokens[line], tokens.bg)).toBeGreaterThanOrEqual(MIN_LINE_CONTRAST);
    expect(tokens.line).toBe(DARK_TOKENS.line);
  });

  it('keeps a theme border that shows', () => {
    expect(tokensFromVsCodeTheme({ ...FLAT, 'editorGroup.border': '#3a3f47' }).line).toBe('#3a3f47');
    // A faint one is drawn toward the text color instead, keeping its hue.
    expect(tokensFromVsCodeTheme({ ...FLAT, 'editorGroup.border': '#2b2f36' }).line).not.toBe('#2b2f36');
  });

  it('keeps the accent visible against the background', () => {
    const tokens = tokensFromVsCodeTheme(FLAT);
    expect(contrast(tokens.accent, tokens.bg)).toBeGreaterThanOrEqual(MIN_ACCENT_CONTRAST);
    expect(tokensFromVsCodeTheme({ ...FLAT, focusBorder: '#61afef' }).accent).toBe('#61afef');
  });

  it("reads the workbench's tab colors, laying translucent ones over the tab", () => {
    const tokens = tokensFromVsCodeTheme(FLAT);
    expect(tokens['tab-on']).toBe('#23272e');
    expect(tokens.tab).toBe('#16191d');
    expect(tokens['tab-row']).toBe('#16191d');
    expect(tokens['tab-on-fg']).toBe('#d7dae0');
    expect(tokens['tab-fg']).toBe(mix('#16191d', '#ffffff', 0x80 / 255));
    expect(tokens['tab-on-edge']).toBe('#b4b4b4');
    // No hover color: hover keeps the tab's own; no edge: the row's line runs under it.
    expect(tokens['tab-hover']).toBe(tokens.tab);
    expect(tokensFromVsCodeTheme({})['tab-on-edge']).toBe(DARK_TOKENS.line);
  });

  it('gives the workbench its dividers and tab accent in the app tokens', () => {
    const tokens = tokensFromVsCodeTheme(FLAT);
    const colors = workbenchColors(tokens);
    expect(Object.keys(colors).sort()).toEqual(Object.keys(WORKBENCH_FROM_TOKENS).sort());
    for (const key of ['sideBar.border', 'editorGroupHeader.tabsBorder', 'tab.border', 'panel.border'])
      expect(colors[key]).toBe(tokens.line);
    expect(colors['tab.activeBorderTop']).toBe(tokens.accent);
    // Hover, selection and focus as the app's lists draw them.
    expect(colors['list.hoverBackground']).toBe(tokens.hover);
    expect(colors['list.activeSelectionBackground']).toBe(tokens.sel);
    expect(colors['list.inactiveSelectionBackground']).toBe(tokens.sel);
    expect(colors.focusBorder).toBe(tokens.accent);
    expect(colors['sideBarTitle.foreground']).toBe(tokens['fg-lo']);
    // Read back through the bridge, the customized theme gives the same tokens: it settles.
    expect(tokensFromVsCodeTheme({ ...FLAT, ...colors })).toEqual(tokens);
  });

  it("draws the workbench's menus, palette, hovers, fields and buttons as the app's", () => {
    const tokens = tokensFromVsCodeTheme(FLAT);
    const colors = workbenchColors(tokens);
    for (const key of ['menu.background', 'quickInput.background', 'editorHoverWidget.background'])
      expect(colors[key]).toBe(tokens.raised);
    expect(colors['menu.selectionBackground']).toBe(tokens.hover);
    expect(colors['quickInputList.focusBackground']).toBe(tokens.sel);
    expect(colors['editorWidget.border']).toBe(tokens['line-3']);
    expect(colors['input.background']).toBe(tokens.input);
    expect(colors['button.background']).toBe(tokens['accent-2']);
    expect(colors['button.foreground']).toBe(tokens['on-accent']);
    // A light theme settles too.
    const light = tokensFromVsCodeTheme({ 'editor.background': '#ffffff', 'editor.foreground': '#24292f' });
    expect(
      tokensFromVsCodeTheme({
        ...workbenchColors(light),
        'editor.background': '#ffffff',
        'editor.foreground': '#24292f',
      }),
    ).toEqual(light);
  });
});
