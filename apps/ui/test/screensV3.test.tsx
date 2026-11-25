/**
 * Window v3's other screens: the real skills update count, Work's 200 px columns, Settings
 * without the sections of features that are off, and MCP's dense Installed list.
 */
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { DEFAULT_FEATURES } from '@strukt/shared/browser';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { App } from '../src/App';
import { pendingUpdates } from '../src/skills/useSkills';
import { useUi } from '../src/store';

beforeEach(() => {
  localStorage.clear();
  useUi.setState({
    sidebar: {},
    focus: false,
    peek: false,
    features: { ...DEFAULT_FEATURES },
    hiddenNav: [],
  });
});

describe('Skills', () => {
  it('counts only updates for skills that are installed where the update is for', () => {
    const installed = [
      { scope: 'harbor', label: 'harbor', where: '.claude/skills', skills: [{ name: 'turborepo' }] },
    ] as never;
    expect(pendingUpdates([{ scope: 'harbor', skills: ['turborepo', 'gone', 'also-gone'] }], installed)).toBe(
      1,
    );
    expect(pendingUpdates([{ scope: 'other', skills: ['turborepo'] }], installed)).toBe(0);
    expect(pendingUpdates([{ scope: 'harbor', skills: ['turborepo'] }], null)).toBe(0);
  });
});

describe('Work', () => {
  it('lays its five columns at 200 px or more and scrolls them sideways', () => {
    const css = readFileSync(join(__dirname, '../src/work/Work.module.css'), 'utf8');
    const board = /\.board \{[^}]*\}/.exec(css)![0];
    expect(board).toContain('repeat(5, minmax(200px, 1fr))');
    expect(board).toContain('overflow: auto');
  });
});

describe('Settings', () => {
  it('hides the sections of features that are off', () => {
    act(() =>
      useUi.setState({
        route: { view: 'settings' },
        features: { ...DEFAULT_FEATURES, work: false, reviews: false },
      }),
    );
    render(<App />);
    const sections = within(screen.getByRole('navigation', { name: 'Settings sections' }));
    expect(sections.queryByRole('button', { name: 'Work and queue' })).toBeNull();
    expect(sections.queryByRole('button', { name: 'Code Review' })).toBeNull();
    expect(sections.getByRole('button', { name: 'Pull requests' })).toBeTruthy();
    expect(document.body.textContent).not.toContain('undefined');
  });
});

describe('Settings in the sidebar', () => {
  it('swaps the sidebar to Close settings, search, the sections and the projects', async () => {
    act(() => useUi.setState({ route: { view: 'work' }, settingsSection: 'features', settingsQuery: '' }));
    render(<App />);
    act(() => useUi.getState().go({ view: 'settings' }));
    const nav = within(screen.getByRole('navigation', { name: 'Main' }));
    expect(nav.getByRole('button', { name: /Close settings/ })).toBeTruthy();
    expect(nav.getByRole('searchbox', { name: 'Search settings' })).toBeTruthy();
    const sections = within(nav.getByRole('navigation', { name: 'Settings sections' }));
    await userEvent.click(sections.getByRole('button', { name: 'Appearance' }));
    expect(screen.getByRole('heading', { level: 2, name: 'Appearance' })).toBeTruthy();
    // One nav: the page has no second list of sections.
    expect(screen.getAllByRole('navigation', { name: 'Settings sections' })).toHaveLength(1);
    const projects = within(nav.getByRole('navigation', { name: 'Project settings' }));
    await userEvent.click(projects.getByRole('button', { name: 'web' }));
    expect(useUi.getState().settingsProject).toBe('web');
    // Esc goes back to where you were.
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(useUi.getState().route).toEqual({ view: 'work' });
  });

  it('keeps the sections on the page beside the rail', () => {
    act(() => useUi.setState({ route: { view: 'settings' }, sidebar: { settings: 'rail' } }));
    render(<App />);
    expect(screen.getByRole('main').querySelector('nav[aria-label="Settings sections"]')).toBeTruthy();
  });
});

describe('MCP', () => {
  it('lists installed servers as dense rows with Remove on each', async () => {
    act(() => useUi.setState({ route: { view: 'mcp' } }));
    render(<App />);
    await userEvent.click(await screen.findByRole('radio', { name: /^Installed/ }));
    const removes = await screen.findAllByRole('button', { name: /^Remove / });
    expect(removes.length).toBeGreaterThan(0);
  });
});
