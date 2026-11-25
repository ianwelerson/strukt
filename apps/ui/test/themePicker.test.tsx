import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { DEFAULT_FEATURES } from '@strukt/shared/browser';
import { contrast, LINE_CONTRAST, LINE_SURFACES } from '@strukt/ui-kit';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { App } from '../src/App';
import { AppearanceSettings } from '../src/settings/Appearance';
import { useUi } from '../src/store';
import { startTestEngine, type TestEngine } from './engine';

const slow = { timeout: 4000 };
let engine: TestEngine | undefined;

const SAND = {
  'sand.solarized-sand': {
    name: 'Solarized Sand',
    themes: [
      {
        label: 'Solarized Sand',
        uiTheme: 'vs' as const,
        colors: { 'editor.background': '#fdf6e3', 'editor.foreground': '#586e75', focusBorder: '#268bd2' },
      },
    ],
  },
};

/** The page never shows a value it didn't have. */
const noUndefined = () => expect(document.body.textContent).not.toMatch(/undefined|NaN|\[object/);
const root = () => document.documentElement;
/** The applied theme's borders are readable on every surface (ui-kit's one border derivation). */
const bordersReadable = () => {
  const token = (name: string) => root().style.getPropertyValue(`--${name}`);
  for (const line of ['line', 'line-2', 'line-3'] as const)
    for (const surface of LINE_SURFACES)
      expect(contrast(token(line), token(surface))).toBeGreaterThanOrEqual(LINE_CONTRAST[line] - 0.01);
};

beforeEach(() => {
  localStorage.clear();
  root().removeAttribute('style');
  delete root().dataset.theme;
  useUi.setState({
    route: { view: 'settings' },
    settingsSection: 'appearance',
    dialog: null,
    features: { ...DEFAULT_FEATURES },
  });
});
afterEach(async () => {
  await engine?.close();
  engine = undefined;
});

describe('Settings › Appearance › Theme', () => {
  it('picks a built-in light theme for the app and every editor', async () => {
    engine = startTestEngine();
    render(<App />);
    expect(await screen.findByText('One Dark Pro Night Flat', {}, slow)).toBeTruthy();
    expect(
      screen.getByText(/The app and every editor use it\. Strukt’s default\. It installs from Open VSX/),
    ).toBeTruthy();
    noUndefined();

    await userEvent.click(screen.getByRole('button', { name: 'Change…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Choose a theme' });
    const installed = within(dialog).getByRole('list', { name: 'Installed themes' });
    expect(within(installed).getByText('Dark Modern')).toBeTruthy();
    // Open VSX's most installed themes, before you type.
    expect(await within(dialog).findByText('Most installed on Open VSX', {}, slow)).toBeTruthy();
    noUndefined();

    await userEvent.click(within(installed).getByRole('button', { name: /^Light Modern/ }));
    await waitFor(() => expect(engine!.userData.settings()['workbench.colorTheme']).toBe('Light Modern'));
    expect(
      within(installed)
        .getByRole('button', { name: /^Light Modern/ })
        .getAttribute('aria-current'),
    ).toBe('true');
    // The app's tokens come from the same theme.
    expect(root().dataset.theme).toBe('light');
    expect(root().style.getPropertyValue('--bg')).toBe('#ffffff');
    bordersReadable();

    // And back to a dark one, with readable borders too.
    await userEvent.click(within(installed).getByRole('button', { name: /^Dark Modern/ }));
    await waitFor(() => expect(root().dataset.theme).toBe('dark'));
    expect(root().style.getPropertyValue('--bg')).toBe('#1f1f1f');
    bordersReadable();
    await userEvent.click(within(installed).getByRole('button', { name: /^Light Modern/ }));
    await waitFor(() => expect(root().dataset.theme).toBe('light'));

    await userEvent.click(within(dialog).getByRole('button', { name: 'Done' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByText(/The app and every editor use it\. Your choice\./)).toBeTruthy();
    noUndefined();
  });

  it('installs a theme from Open VSX only after you confirm', async () => {
    engine = startTestEngine({ themeGallery: SAND });
    render(<App />);
    await userEvent.click(await screen.findByRole('button', { name: 'Change…' }, slow));
    const dialog = await screen.findByRole('dialog', { name: 'Choose a theme' });
    await userEvent.type(within(dialog).getByRole('searchbox', { name: 'Search themes' }), 'sand');
    expect(within(dialog).getByText('No installed theme matches. Open VSX may have one below.')).toBeTruthy();
    const found = await within(dialog).findByRole('list', { name: 'Themes on Open VSX' }, slow);
    await waitFor(() => expect(engine!.openVsxCalls.at(-1)).toContain('query=sand'));
    expect(within(found).getByText('Solarized Sand')).toBeTruthy();
    expect(within(found).getByText('1k installs')).toBeTruthy();
    expect(within(found).getByText('Solarized Sand for the editor')).toBeTruthy();

    await userEvent.click(within(found).getByRole('button', { name: 'Install…' }));
    const confirm = within(found).getByRole('group', { name: 'Install Solarized Sand' });
    expect(within(confirm).getByText(/Install Solarized Sand from Open VSX\?/)).toBeTruthy();
    expect(engine.installs).toEqual([]);
    // Cancel leaves everything as it was.
    await userEvent.click(within(confirm).getByRole('button', { name: 'Cancel' }));
    expect(within(found).queryByRole('group')).toBeNull();
    expect(engine.installs).toEqual([]);

    await userEvent.click(within(found).getByRole('button', { name: 'Install…' }));
    await userEvent.click(
      within(within(found).getByRole('group', { name: 'Install Solarized Sand' })).getByRole('button', {
        name: 'Install',
      }),
    );
    expect(await within(dialog).findByText('Installed. Using Solarized Sand.', {}, slow)).toBeTruthy();
    expect(engine.installs).toEqual([['sand.solarized-sand']]);
    expect(engine.userData.settings()['workbench.colorTheme']).toBe('Solarized Sand');
    expect(within(found).getByText('Installed')).toBeTruthy();
    expect(root().style.getPropertyValue('--bg')).toBe('#fdf6e3');
    expect(root().dataset.theme).toBe('light');
    bordersReadable();
    noUndefined();
  });

  it('offers your VS Code theme on first run, and keeps the default when you say no', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'strukt-vscode-theme-'));
    mkdirSync(join(dir, 'User'));
    writeFileSync(join(dir, 'User', 'settings.json'), '{ "workbench.colorTheme": "Default Light+" }\n');
    engine = startTestEngine({
      vscode: { userDir: join(dir, 'User'), extensionsDir: join(dir, 'extensions') },
    });
    render(<App />);
    const offer = await screen.findByRole('group', { name: 'Your VS Code theme' }, slow);
    expect(within(offer).getByText('Use Light+?')).toBeTruthy();
    expect(within(offer).getByText('VS Code uses it. Nothing in VS Code changes.')).toBeTruthy();
    noUndefined();

    await userEvent.click(within(offer).getByRole('button', { name: 'Use it' }));
    expect(await screen.findByText(/From VS Code\./, {}, slow)).toBeTruthy();
    expect(screen.queryByRole('group', { name: 'Your VS Code theme' })).toBeNull();
    expect(engine.userData.settings()['workbench.colorTheme']).toBe('Light+');
    expect(engine.userData.themeRecord()?.source).toBe('imported');
    expect(root().dataset.theme).toBe('light');
  });

  it('says no to the offer for good', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'strukt-vscode-theme-'));
    mkdirSync(join(dir, 'User'));
    writeFileSync(join(dir, 'User', 'settings.json'), '{ "workbench.colorTheme": "Dark+" }\n');
    engine = startTestEngine({
      vscode: { userDir: join(dir, 'User'), extensionsDir: join(dir, 'extensions') },
    });
    render(<App />);
    const offer = await screen.findByRole('group', { name: 'Your VS Code theme' }, slow);
    await userEvent.click(within(offer).getByRole('button', { name: 'Keep Strukt’s' }));
    await waitFor(() => expect(screen.queryByRole('group', { name: 'Your VS Code theme' })).toBeNull());
    expect(engine.userData.themeRecord()?.offerDismissed).toBe(true);
    expect(engine.userData.settings()['workbench.colorTheme']).toBeUndefined();
  });
});

describe('Settings › Appearance with sample data', () => {
  it('shows the theme and says it changes once connected', () => {
    act(() => {
      render(<AppearanceSettings />);
    });
    expect(screen.getByText('One Dark Pro Night Flat')).toBeTruthy();
    expect(
      screen.getByText('The app and every editor use it. It changes once Strukt is connected to its engine.'),
    ).toBeTruthy();
    expect(screen.getByText('Open Strukt connected to its engine to change the theme.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Change…' })).toBeNull();
    noUndefined();
  });
});
