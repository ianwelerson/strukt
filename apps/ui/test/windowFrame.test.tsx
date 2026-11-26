/**
 * Window v3 (ADR 0069): one 48 px bar per screen and no title bar, the rail and the side panel's
 * sheet below 1,180 px, focus mode, F6 between areas, the status bar and the state words.
 */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { DEFAULT_FEATURES } from '@strukt/shared/browser';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { App } from '../src/App';
import { useWorkspace } from '../src/data/workspace';
import { isRunning, spaceState, STATE_WORD } from '../src/data/spaceState';
import { runningText } from '../src/shell/StatusBar';
import { useUi, type Route } from '../src/store';

beforeEach(() => {
  localStorage.clear();
  window.innerWidth = 1440;
  useUi.setState({
    route: { view: 'home' },
    sidebar: {},
    peek: false,
    focus: false,
    switcherOpen: false,
    features: { ...DEFAULT_FEATURES },
    navGroup: 'project',
    navScope: 'all',
    hiddenNav: [],
    homeTab: 'overview',
    panelHidden: false,
    narrow: false,
    sheetOpen: false,
    autoRail: false,
    spaceOverview: {},
  });
});

afterEach(() => {
  window.innerWidth = 1440;
});

const nav = () => screen.getByRole('navigation', { name: 'Main' });
const narrow = () =>
  act(() => {
    window.innerWidth = 1000;
    window.dispatchEvent(new Event('resize'));
  });

describe('one bar per screen', () => {
  const screens: [Route, string][] = [
    [{ view: 'home' }, 'Home'],
    [{ view: 'work' }, 'Work'],
    [{ view: 'reviews' }, 'Code Review'],
    [{ view: 'activity' }, 'Activity'],
    [{ view: 'skills' }, 'Skills'],
    [{ view: 'mcp' }, 'MCP'],
    [{ view: 'help' }, 'Help'],
    [{ view: 'settings' }, 'Settings'],
    [{ project: 'web', tab: 'overview' }, 'web'],
    [{ space: 'yearly' }, 'Yearly price shown as monthly'],
  ];
  it.each(screens)('%o has one top bar with its title, under the title row', (route, title) => {
    act(() => useUi.getState().go(route));
    render(<App />);
    const bars = screen.getAllByTestId('topbar');
    expect(bars).toHaveLength(1);
    expect(within(bars[0]!).getByRole('heading', { level: 1, name: title })).toBeTruthy();
    // The title row holds Search on every screen. On Settings the sidebar also has Settings' own search.
    expect(
      within(screen.getByTestId('titlebar')).getByRole('button', { name: 'Search and switch' }),
    ).toBeTruthy();
    if ('view' in route && route.view === 'settings')
      expect(within(nav()).getByRole('searchbox', { name: 'Search settings' })).toBeTruthy();
    expect(document.body.textContent).not.toContain('undefined');
  });

  it("puts a space's view switch in the bar as tabs that name the content", () => {
    act(() => useUi.getState().go({ space: 'yearly' }));
    render(<App />);
    const tabs = screen.getByRole('tablist', { name: 'Space view' });
    for (const t of within(tabs).getAllByRole('tab'))
      expect(document.getElementById(t.getAttribute('aria-controls')!)).toBeTruthy();
    // The row under the bar: the step track and the current step, never the branch.
    const row = screen.getByTestId('space-row');
    expect(row.textContent).toMatch(/Step \d of 5/);
    expect(row.textContent).not.toContain('hbr-12-yearly-price');
    // The branch is in the status bar.
    expect(screen.getByRole('contentinfo', { name: 'Status' }).textContent).toContain('hbr-12-yearly-price');
  });
});

describe('narrow windows', () => {
  it('fold the sidebar to the rail on every screen below 1,180 px', async () => {
    render(<App />);
    narrow();
    await waitFor(() => expect(useUi.getState().autoRail).toBe(true));
    expect(
      within(screen.getByTestId('titlebar')).getByRole('button', { name: 'Open the sidebar' }),
    ).toBeTruthy();
  });

  it('open the side panel as a modal sheet that Esc and the scrim close', async () => {
    act(() => useUi.getState().go({ space: 'yearly' }));
    render(<App />);
    narrow();
    // Closed by default.
    await waitFor(() => expect(useUi.getState().narrow).toBe(true));
    expect(screen.queryByRole('dialog', { name: 'Side panel' })).toBeNull();
    const toggle = screen.getByRole('button', { name: 'Show the side panel' });
    await userEvent.click(toggle);
    const sheet = await screen.findByRole('dialog', { name: 'Side panel' });
    expect(sheet.getAttribute('aria-modal')).toBe('true');
    // Focus moved in.
    await waitFor(() => expect(sheet.contains(document.activeElement)).toBe(true));
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Side panel' })).toBeNull();
    // The scrim closes it too.
    await userEvent.click(screen.getByRole('button', { name: 'Show the side panel' }));
    await screen.findByRole('dialog', { name: 'Side panel' });
    await userEvent.click(screen.getByTestId('sheet-scrim'));
    expect(screen.queryByRole('dialog', { name: 'Side panel' })).toBeNull();
    // A click on the sheet's empty space keeps focus in it, so Esc still closes it.
    await userEvent.click(screen.getByRole('button', { name: 'Show the side panel' }));
    const again = await screen.findByRole('dialog', { name: 'Side panel' });
    await userEvent.click(again);
    expect(again.contains(document.activeElement)).toBe(true);
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('dialog', { name: 'Side panel' })).toBeNull();
  });
});

describe('focus mode', () => {
  it('hides the sidebar and the side panel, and keeps the bar, row and status bar', () => {
    act(() => useUi.getState().go({ space: 'yearly' }));
    render(<App />);
    expect(document.querySelector('[data-area="panel"]')).toBeTruthy();
    fireEvent.keyDown(window, { key: '.', metaKey: true });
    expect(screen.queryByRole('navigation', { name: 'Main' })).toBeNull();
    expect(document.querySelector('[data-area="panel"]')).toBeNull();
    // No toggle for a panel focus mode keeps hidden.
    expect(screen.queryByRole('button', { name: /side panel/ })).toBeNull();
    expect(screen.getByTestId('topbar')).toBeTruthy();
    expect(screen.getByTestId('space-row')).toBeTruthy();
    expect(screen.getByRole('contentinfo', { name: 'Status' })).toBeTruthy();
    // The left edge peeks the sidebar in.
    fireEvent.mouseEnter(document.querySelector('[class*="edge"]')!);
    expect(screen.getByRole('navigation', { name: 'Main' })).toBeTruthy();
  });
});

describe('F6', () => {
  it('moves between the title row, sidebar, bar, row, content, panel and status bar, and back with ⇧F6', () => {
    act(() => useUi.getState().go({ space: 'yearly' }));
    render(<App />);
    const area = () => document.activeElement?.closest('[data-area]')?.getAttribute('data-area');
    const seen: (string | null | undefined)[] = [];
    for (let i = 0; i < 7; i++) {
      fireEvent.keyDown(window, { key: 'F6' });
      seen.push(area());
    }
    expect(seen).toEqual(['title', 'sidebar', 'bar', 'row', 'content', 'panel', 'status']);
    fireEvent.keyDown(window, { key: 'F6', shiftKey: true });
    expect(area()).toBe('panel');
  });
});

describe('the status bar', () => {
  it('says "N of 4 running" from spaces working or setting up, with pacing off and queue paused', () => {
    const slots = { used: 0, capacity: 4, mode: 'auto', queuePaused: false, pacing: true } as const;
    expect(runningText(3, slots)).toBe('3 of 4 running');
    expect(runningText(2, { ...slots, pacing: false })).toBe('2 of 4 running, pacing off');
    expect(runningText(1, { ...slots, queuePaused: true })).toBe('1 of 4 running, queue paused');
    expect(isRunning({ status: 'setup' })).toBe(true);
    expect(isRunning({ status: 'working' })).toBe(true);
    expect(isRunning({ status: 'needs' })).toBe(false);
  });

  it('shows Needs you, memory, running, the engine and AI today', () => {
    render(<App />);
    const status = screen.getByRole('contentinfo', { name: 'Status' });
    expect(within(status).getByTitle('Spaces that need you')).toBeTruthy();
    expect(status.textContent).toMatch(/\d of \d running/);
    expect(status.textContent).toContain('AI today');
    expect(status.textContent).not.toContain('ahead');
  });

  it('shortens "AI today ≈ $33.44, 5-hour 42%" to "AI ≈ $33.44" when the window is narrow', () => {
    render(<App />);
    const status = screen.getByRole('contentinfo', { name: 'Status' });
    const ai = within(status).getByTitle(/^AI today across/);
    expect(ai.textContent).toBe('AI today≈ $33.44, 5-hour 42%');
    // The narrow rule hides every .sbHide part: what is left is the short label.
    const narrow = ai.cloneNode(true) as HTMLElement;
    narrow.querySelectorAll('[class*="sbHide"]').forEach((el) => el.remove());
    expect(narrow.textContent).toBe('AI≈ $33.44');
  });

  it('shows "–" and no Needs you while the engine is stopped', () => {
    render(<App />);
    act(() => useWorkspace.setState({ engine: 'connecting' }));
    const status = screen.getByRole('contentinfo', { name: 'Status' });
    expect(within(status).queryByTitle('Spaces that need you')).toBeNull();
    expect(status.textContent).toContain('–');
    expect(status.textContent).toContain('Connecting');
    act(() => useWorkspace.setState({ engine: 'browser' }));
  });
});

describe('state words', () => {
  it('name every state the way the whole app does', () => {
    expect(spaceState({ status: 'needs' })).toBe('needs');
    expect(spaceState({ status: 'idle' })).toBe('needs');
    expect(spaceState({ status: 'working' })).toBe('working');
    expect(spaceState({ status: 'paused' })).toBe('memory');
    expect(spaceState({ status: 'working' }, { hold: { reason: 'memory', level: 'critical' } })).toBe(
      'memory',
    );
    expect(
      spaceState(
        { status: 'needs' },
        {
          hold: {
            reason: 'usage_limit',
            provider: 'x',
            limit: 'l',
            until: 0,
            resetsAt: null,
            unlimited: false,
          },
        },
      ),
    ).toBe('usage');
    expect(spaceState({ status: 'needs' }, { hold: { reason: 'offline' } })).toBe('offline');
    expect(spaceState({ status: 'needs' }, { signInFailed: true })).toBe('signin');
    expect(spaceState({ status: 'setup' })).toBe('setup');
    expect(spaceState({ status: 'blocked' })).toBe('failed');
    expect(spaceState({ status: 'review' })).toBe('pr');
    expect(spaceState({ status: 'review' }, { approved: true })).toBe('approved');
    expect(spaceState({ status: 'done' })).toBe('merged');
    expect(STATE_WORD.needs).toBe('Needs you');
    expect(STATE_WORD.memory).toBe('Paused for memory');
    expect(STATE_WORD.usage).toBe('Paused for usage');
    expect(STATE_WORD.approved).toBe('PR approved');
    expect(Object.values(STATE_WORD)).not.toContain('Your turn');
    expect(Object.values(STATE_WORD)).not.toContain('Running');
  });

  it('gives each sidebar row its state icon, and no "Your turn" anywhere', () => {
    render(<App />);
    const rows = [...nav().querySelectorAll('[data-space-state]')];
    expect(rows.length).toBeGreaterThan(3);
    for (const r of rows) expect(r.querySelector('[role="img"]')?.getAttribute('aria-label')).toBeTruthy();
    expect(document.body.textContent).not.toContain('Your turn');
  });
});
