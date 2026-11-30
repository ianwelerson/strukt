import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { DEFAULT_FEATURES, type FeatureId } from '@strukt/shared/browser';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { App } from '../src/App';
import { settingsSections } from '../src/settings/SettingsNav';
import { useUi } from '../src/store';
import { SETTINGS_SECTIONS } from '../src/views/Views';
import { startTestEngine, type TestEngine } from './engine';

let engine: TestEngine | undefined;
const allOn = Object.fromEntries(Object.keys(DEFAULT_FEATURES).map((k) => [k, true])) as Record<
  FeatureId,
  boolean
>;

beforeEach(() => {
  localStorage.clear();
  useUi.setState({
    route: { view: 'settings' },
    settingsSection: 'features',
    settingsProject: null,
    dialog: null,
    features: allOn,
  });
});
afterEach(async () => {
  await engine?.close();
  engine = undefined;
});

describe('every Settings section on the engine', () => {
  it('shows its title, finishes loading and has no broken values', { timeout: 30_000 }, async () => {
    engine = startTestEngine();
    // Every feature on in the engine too: the window takes the engine's switches when it connects.
    for (const id of Object.keys(allOn))
      engine.core.settings.set({ key: `features.${id}`, value: true } as never);
    render(<App />);
    const nav = await screen.findByRole('navigation', { name: 'Settings sections' }, { timeout: 4000 });
    for (const s of SETTINGS_SECTIONS) {
      await userEvent.click(within(nav).getByRole('button', { name: s.label }));
      const main = screen.getByRole('main');
      await waitFor(() => expect(main.textContent).not.toMatch(/Loading…/), { timeout: 4000 });
      expect(within(main).getAllByRole('heading', { level: 2 })[0]!.textContent, s.id).toBe(s.label);
      // Every section links to its page of the guide from its title.
      expect(within(main).queryAllByRole('button', { name: 'Help' }).length, s.id).toBeGreaterThan(0);
      expect(main.textContent, s.id).not.toMatch(/undefined|NaN|\[object Object\]/);
      expect(main.textContent, s.id).not.toContain('connected to its engine');
    }
  });

  it('says once that a section needs the engine, in the browser preview', async () => {
    render(<App />);
    const nav = screen.getByRole('navigation', { name: 'Settings sections' });
    for (const s of SETTINGS_SECTIONS) {
      await userEvent.click(within(nav).getByRole('button', { name: s.label }));
      const said =
        screen.getByRole('main').textContent!.split('connected to its engine to change these').length - 1;
      expect(said, s.id).toBeLessThanOrEqual(1);
    }
  });

  it('opens every tab of a project’s settings without broken values', { timeout: 30_000 }, async () => {
    engine = startTestEngine();
    useUi.setState({ settingsSection: 'projects', settingsProject: engine.projectId });
    render(<App />);
    const tabs = await screen.findByRole('tablist', { name: 'Project settings' }, { timeout: 4000 });
    for (const tab of within(tabs).getAllByRole('tab')) {
      await userEvent.click(tab);
      const panel = screen.getByRole('tabpanel');
      await waitFor(() => expect(panel.textContent).not.toMatch(/Loading…/), { timeout: 4000 });
      expect(panel.getAttribute('aria-label')).toBe(tab.textContent);
      expect(panel.textContent, tab.textContent!).not.toMatch(/undefined|NaN|\[object Object\]/);
      expect(panel.textContent!.trim().length, tab.textContent!).toBeGreaterThan(20);
    }
  });
});

describe('Search settings', () => {
  it('finds what a section shows beyond its catalog rows', () => {
    const found = (q: string) => settingsSections(allOn, q).shown.map((s) => s.id);
    expect(found('theme')).toContain('appearance');
    expect(found('outside agents')).toContain('connections');
    expect(found('api source')).toContain('connections');
    expect(found('license')).toContain('about');
    expect(found('open vsx')).toContain('editor');
    expect(found('requirements')).toContain('setup');
    expect(found('zzzz')).toEqual(['features']);
  });
});
