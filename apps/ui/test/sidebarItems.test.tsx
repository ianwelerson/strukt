/**
 * Hiding views from the sidebar (Settings › Appearance) and the rail's Settings and Help
 * buttons. A hidden view keeps working: the switcher and links still open it.
 */
import { act, cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { DEFAULT_FEATURES } from '@strukt/shared/browser';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { App } from '../src/App';
import { NAV, navShown } from '../src/shell/Sidebar';
import { useUi } from '../src/store';

beforeEach(() => {
  localStorage.clear();
  useUi.setState({
    route: { view: 'settings' },
    settingsSection: 'appearance',
    sidebar: { space: 'rail' },
    peek: false,
    focus: false,
    switcherOpen: false,
    features: { ...DEFAULT_FEATURES },
    hiddenNav: [],
    flyout: null,
  });
});
afterEach(cleanup);

const nav = () => within(screen.getByRole('navigation', { name: 'Main' }));
const toggle = (label: string) => screen.getByRole('switch', { name: `Show ${label} in the sidebar` });

describe('hiding views from the sidebar', () => {
  it('lists every sidebar view in Settings › Appearance', () => {
    render(<App />);
    for (const n of NAV) expect(toggle(n.label).getAttribute('aria-checked')).toBe('true');
    expect(screen.getByText(/A hidden view keeps running/)).toBeTruthy();
    expect(document.body.textContent).not.toContain('undefined');
  });

  it('hides a view from the sidebar and still opens it from the switcher', async () => {
    render(<App />);
    // On Settings the footer keeps History, Help and Settings only.
    expect(nav().queryByRole('button', { name: 'Skills' })).toBeNull();
    await userEvent.click(toggle('Skills'));
    expect(useUi.getState().hiddenNav).toEqual(['skills']);
    act(() => useUi.getState().go({ view: 'home' }));
    expect(nav().queryByRole('button', { name: 'Skills' })).toBeNull();
    expect(nav().getByRole('button', { name: 'MCP' })).toBeTruthy();
    // The feature stays on, and the view still opens.
    expect(useUi.getState().features.skills).toBe(true);
    act(() => useUi.getState().setSwitcher(true));
    expect(await screen.findByRole('option', { name: /Skills/ })).toBeTruthy();
    act(() => useUi.getState().go({ view: 'skills' }));
    expect(useUi.getState().route).toEqual({ view: 'skills' });
    // Back on: it shows again, as an icon in the footer.
    act(() => useUi.getState().setNavHidden('skills', false));
    expect(nav().getByRole('button', { name: 'Skills' })).toBeTruthy();
  });

  it('hides views in the rail too', () => {
    useUi.setState({ hiddenNav: ['activity'], route: { space: 'yearly' } });
    render(<App />);
    expect(nav().queryByRole('button', { name: 'Activity' })).toBeNull();
    expect(nav().getByRole('button', { name: 'Work' })).toBeTruthy();
  });

  it('shows a feature that is off as off, and keeps it out of the way', () => {
    useUi.setState({ features: { ...DEFAULT_FEATURES, reviews: false } });
    render(<App />);
    const t = toggle('Code Review');
    expect(t.getAttribute('aria-checked')).toBe('false');
    expect(t.hasAttribute('disabled')).toBe(true);
    expect(screen.getByText('Off in Features, so it is hidden and idle.')).toBeTruthy();
  });

  it('keeps at least one view in the sidebar', async () => {
    useUi.setState({ hiddenNav: NAV.map((n) => n.id).filter((id) => id !== 'home') });
    render(<App />);
    expect(toggle('Home').hasAttribute('disabled')).toBe(true);
    expect(screen.getByText('The sidebar keeps at least one of these.')).toBeTruthy();
    await userEvent.click(toggle('Work'));
    expect(toggle('Home').hasAttribute('disabled')).toBe(false);
  });

  it('works out what the sidebar shows from features and hidden views', () => {
    const ids = (f = DEFAULT_FEATURES, h: Parameters<typeof navShown>[1] = []) =>
      navShown(f, h).map((n) => n.id);
    expect(ids()).toEqual(NAV.map((n) => n.id));
    expect(ids(DEFAULT_FEATURES, ['skills'])).not.toContain('skills');
    expect(ids({ ...DEFAULT_FEATURES, work: false })).not.toContain('work');
  });
});

describe('right-click Hide from sidebar', () => {
  const rightClick = (el: Element) => userEvent.pointer({ keys: '[MouseRight]', target: el });

  it('hides a view from its menu, says where to show it again and undoes it', async () => {
    useUi.setState({ route: { view: 'home' }, sidebar: {} });
    render(<App />);
    await rightClick(nav().getByRole('button', { name: 'Skills' }));
    const menu = await screen.findByRole('menu');
    expect(menu.textContent).not.toContain('undefined');
    await userEvent.click(within(menu).getByRole('menuitem', { name: 'Hide from sidebar' }));
    expect(useUi.getState().hiddenNav).toEqual(['skills']);
    expect(nav().queryByRole('button', { name: 'Skills' })).toBeNull();
    const notice = screen.getAllByRole('status').find((s) => s.textContent?.includes('Skills is hidden'))!;
    expect(notice.textContent).toContain('Skills is hidden. Show it again in Settings › Appearance.');
    await userEvent.click(within(notice).getByRole('button', { name: 'Undo' }));
    expect(useUi.getState().hiddenNav).toEqual([]);
    expect(nav().getByRole('button', { name: 'Skills' })).toBeTruthy();
    expect(screen.queryByText(/Skills is hidden/)).toBeNull();
  });

  it('keeps the last view, and opens the sidebar settings', async () => {
    useUi.setState({
      route: { view: 'home' },
      sidebar: {},
      hiddenNav: NAV.map((n) => n.id).filter((id) => id !== 'home'),
    });
    render(<App />);
    await rightClick(nav().getByRole('button', { name: /^Home/ }));
    const menu = await screen.findByRole('menu');
    const hide = within(menu).getByRole('menuitem', { name: 'Hide from sidebar' });
    expect(hide.hasAttribute('data-disabled')).toBe(true);
    await userEvent.click(within(menu).getByRole('menuitem', { name: 'Sidebar settings' }));
    expect(useUi.getState().route).toEqual({ view: 'settings' });
    expect(useUi.getState().settingsSection).toBe('appearance');
    expect(useUi.getState().hiddenNav).not.toContain('home');
  });

  it('works in the rail, under its tooltip', async () => {
    useUi.setState({ route: { space: 'yearly' } });
    render(<App />);
    await rightClick(nav().getByRole('button', { name: 'Activity' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Hide from sidebar' }));
    expect(useUi.getState().hiddenNav).toEqual(['activity']);
    expect(nav().queryByRole('button', { name: 'Activity' })).toBeNull();
  });

  it('gives a project row its own actions: new space, pin and hide its spaces', async () => {
    useUi.setState({
      route: { view: 'home' },
      sidebar: {},
      pinnedProjects: [],
      closedProjects: [],
      dialog: null,
    });
    render(<App />);
    const row = nav()
      .getAllByRole('button')
      .find((b) => b.className.includes('prToggle'))!;
    await rightClick(row);
    const menu = await screen.findByRole('menu');
    expect(
      within(menu)
        .getAllByRole('menuitem')
        .map((m) => m.querySelector('[class*="menuLabel"]')?.textContent),
    ).toEqual(['New space', 'Pin to the top', 'Hide spaces']);
    await userEvent.click(within(menu).getByRole('menuitem', { name: 'Pin to the top' }));
    expect(useUi.getState().pinnedProjects).toHaveLength(1);
  });
});

describe('the sidebar footer (Window v3)', () => {
  it('Settings is a rail button like Home, and marks the open one', () => {
    useUi.setState({ route: { view: 'settings' }, sidebar: { settings: 'rail' } });
    render(<App />);
    const home = nav().getByRole('button', { name: /^Home/ });
    const settings = nav().getByRole('button', { name: 'Settings' });
    expect(settings.className).toBe(home.className);
    expect(settings.getAttribute('aria-current')).toBe('page');
    expect(within(screen.getByTestId('titlebar')).getByRole('button', { name: 'Help' })).toBeTruthy();
    expect(nav().queryByRole('button', { name: 'Add a project' })).toBeNull();
  });

  it('puts Activity left and History and Settings right, with Skills and MCP among the views and Help in the title row', () => {
    useUi.setState({ route: { view: 'help' }, sidebar: {} });
    render(<App />);
    const foot = nav()
      .getAllByRole('button')
      .slice(-3)
      .map((b) => b.getAttribute('aria-label'));
    expect(foot).toEqual(['Activity', 'History, archived spaces', 'Settings']);
    const views = [...document.querySelectorAll('[data-nav-view]')].map((b) =>
      b.getAttribute('data-nav-view'),
    );
    expect(views.slice(0, 5)).toEqual(['home', 'work', 'reviews', 'skills', 'mcp']);
    expect(nav().queryByRole('button', { name: 'Help' })).toBeNull();
    expect(
      within(screen.getByTestId('titlebar'))
        .getByRole('button', { name: 'Help' })
        .getAttribute('aria-current'),
    ).toBe('page');
    // The fold toggle sits in the title row, beside the window controls.
    expect(
      within(screen.getByTestId('titlebar')).getByRole('button', { name: 'Fold the sidebar to the rail' }),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Focus mode' })).toBeNull();
  });

  it('hides the left icons of a feature that is off, with no gap', () => {
    useUi.setState({ route: { view: 'home' }, sidebar: {} });
    useUi.getState().setFeature('activity', false);
    render(<App />);
    expect(nav().queryByRole('button', { name: 'Activity' })).toBeNull();
    expect(nav().getByRole('button', { name: 'Skills' })).toBeTruthy();
    useUi.getState().setFeature('activity', true);
  });
});
