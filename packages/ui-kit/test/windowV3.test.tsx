import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it } from 'vitest';
import {
  contrast,
  IconButton,
  LINE_SURFACES,
  Segmented,
  tokensFromVsCodeTheme,
  worstContrast,
  type VsCodeThemeColors,
} from '../src';

// Window v3 (ADR 0069): control outlines at 3:1, muted text at 4.5:1 on the lowest-contrast
// surface it sits on (the selected row), in dark, light and solarized-like themes.
const THEMES: [string, VsCodeThemeColors][] = [
  ['default dark', {}],
  [
    'light',
    {
      'editor.background': '#ffffff',
      'editor.foreground': '#3b3b3b',
      'sideBar.background': '#f8f8f8',
      'list.activeSelectionBackground': '#e8e8e8',
      descriptionForeground: '#6f6f6f',
      focusBorder: '#005fb8',
    },
  ],
  [
    'solarized-like dark',
    { 'editor.background': '#002b36', 'editor.foreground': '#839496', focusBorder: '#2aa198' },
  ],
  [
    'solarized-like light',
    {
      'editor.background': '#fdf6e3',
      'editor.foreground': '#657b83',
      'sideBar.background': '#eee8d5',
      'list.activeSelectionBackground': '#dfca88',
      focusBorder: '#b58900',
    },
  ],
];

describe.each(THEMES)('window v3 tokens, %s', (_name, colors) => {
  const tokens = tokensFromVsCodeTheme(colors);
  it('gives control outlines 3:1 on every surface they sit on', () => {
    for (const surface of LINE_SURFACES)
      expect(contrast(tokens['line-ctl'], tokens[surface])).toBeGreaterThanOrEqual(2.99);
  });
  it('keeps muted text at 4.5:1, the selected row included', () => {
    expect(worstContrast(tokens, 'fg-lo')).toBeGreaterThanOrEqual(4.5);
    expect(contrast(tokens['fg-lo'], tokens.sel)).toBeGreaterThanOrEqual(4.5);
  });
});

function Views() {
  const [v, setV] = useState<'overview' | 'ai' | 'editor'>('overview');
  return (
    <>
      <Segmented
        kind="tabs"
        label="Space view"
        value={v}
        onChange={setV}
        controls={(x) => `view-${x}`}
        options={[
          { value: 'overview', label: 'Overview' },
          { value: 'ai', label: 'AI' },
          { value: 'editor', label: 'Editor' },
        ]}
      />
      <div id={`view-${v}`} role="tabpanel">
        {v}
      </div>
    </>
  );
}

describe('Segmented as tabs', () => {
  it('is a tab list of buttons that name the region they show', () => {
    render(<Views />);
    expect(screen.getByRole('tablist', { name: 'Space view' })).toBeTruthy();
    const tab = screen.getByRole('tab', { name: 'AI' });
    expect(tab.tagName).toBe('BUTTON');
    expect(tab.getAttribute('aria-controls')).toBe('view-ai');
    expect(screen.getByRole('tab', { name: 'Overview' }).getAttribute('aria-selected')).toBe('true');
  });
  it('is one tab stop; arrows, Home and End move and pick', async () => {
    render(<Views />);
    const tabs = screen.getAllByRole('tab');
    expect(tabs.map((t) => t.tabIndex)).toEqual([0, -1, -1]);
    tabs[0]!.focus();
    await userEvent.keyboard('{ArrowRight}');
    expect(screen.getByRole('tab', { name: 'AI' }).getAttribute('aria-selected')).toBe('true');
    await userEvent.keyboard('{End}');
    expect(screen.getByRole('tab', { name: 'Editor' }).getAttribute('aria-selected')).toBe('true');
    await userEvent.keyboard('{Home}');
    expect(screen.getByRole('tab', { name: 'Overview' }).getAttribute('aria-selected')).toBe('true');
    await userEvent.keyboard('{ArrowLeft}');
    expect(screen.getByRole('tabpanel').textContent).toBe('editor');
  });
});

describe('Segmented as options', () => {
  it('is a radio group', () => {
    render(
      <Segmented
        label="Range"
        value="day"
        onChange={() => {}}
        options={[
          { value: 'day', label: 'Day' },
          { value: 'week', label: 'Week' },
        ]}
      />,
    );
    expect(screen.getByRole('radiogroup', { name: 'Range' })).toBeTruthy();
    expect(screen.getByRole('radio', { name: 'Day' }).getAttribute('aria-checked')).toBe('true');
  });
});

describe('IconButton', () => {
  it('has a small size for rows and tab rows', () => {
    render(<IconButton size="sm" label="New space" icon={<span />} />);
    expect(screen.getByRole('button', { name: 'New space' }).className).toMatch(/iconSm/);
  });
});
