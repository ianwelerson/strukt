import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { DEFAULT_FEATURES } from '@strukt/shared/browser';
import { beforeEach, describe, expect, it } from 'vitest';
import { App } from '../src/App';
import { useUi } from '../src/store';
import { useWorkspace } from '../src/data/workspace';

beforeEach(() => {
  localStorage.clear();
  useUi.setState({
    route: { view: 'home' },
    sidebar: { space: 'rail' },
    peek: false,
    focus: false,
    switcherOpen: false,
    features: { ...DEFAULT_FEATURES },
    navGroup: 'project',
    navScope: 'all',
    closedProjects: [],
    openDone: [],
    closedGroups: [],
    hiddenNav: [],
    flyout: null,
    homeTab: 'chat',
    settingsSection: 'features',
    panelHidden: false,
  });
});

const nav = () => screen.getByRole('navigation', { name: 'Main' });

describe('shell', () => {
  it('renders the frame with the main views', () => {
    render(<App />);
    expect(screen.getByTestId('app')).toBeTruthy();
    expect(within(nav()).getByRole('button', { name: /^Home/ })).toBeTruthy();
    for (const label of ['Work', 'Code Review', 'Activity', 'Skills'])
      expect(within(nav()).getByRole('button', { name: label })).toBeTruthy();
    expect(screen.getByRole('heading', { level: 1, name: 'Home' })).toBeTruthy();
  });

  it('navigates between views and marks the current one', async () => {
    render(<App />);
    await userEvent.click(within(nav()).getByRole('button', { name: 'Work' }));
    expect(screen.getByRole('heading', { level: 1, name: 'Work' })).toBeTruthy();
    expect(within(nav()).getByRole('button', { name: 'Work' }).getAttribute('aria-current')).toBe('page');
  });

  it('folds to the rail below 1,180 px on every screen, until you choose', async () => {
    window.innerWidth = 1000;
    useUi.setState({ sidebar: {}, spaceOverview: {}, panelHidden: false });
    try {
      render(<App />);
      await waitFor(() => expect(useUi.getState().autoRail).toBe(true));
      expect(within(nav()).queryByText('Yearly price shown as monthly')).toBeNull();
      // The rail tells spaces apart: initials and a state mark, the title in the tooltip and name.
      expect(
        within(nav()).getByRole('button', { name: /^Yearly price shown as monthly, Working/ }).textContent,
      ).toBe('YP');
      // Your choice wins: ⌘B's button opens the full sidebar, and it stays.
      await userEvent.click(
        within(screen.getByTestId('titlebar')).getByRole('button', { name: 'Open the sidebar' }),
      );
      expect(within(nav()).getByText('Yearly price shown as monthly')).toBeTruthy();
      act(() => {
        window.innerWidth = 1440;
        window.dispatchEvent(new Event('resize'));
      });
      await waitFor(() => expect(useUi.getState().autoRail).toBe(false));
    } finally {
      window.innerWidth = 1440;
      act(() => useUi.getState().setNarrow(false));
    }
  });

  it('collapses the sidebar to a rail and remembers each view separately', async () => {
    useUi.setState({ sidebar: {} });
    render(<App />);
    await userEvent.click(within(nav()).getByRole('button', { name: /Yearly price/ }));
    expect(screen.getByRole('heading', { level: 1, name: 'Yearly price shown as monthly' })).toBeTruthy();
    // Search and the fold toggle sit in the title row, History and Settings at the sidebar's foot.
    expect(
      within(screen.getByTestId('titlebar')).getByRole('button', { name: 'Search and switch' }),
    ).toBeTruthy();
    expect(within(nav()).queryByRole('button', { name: 'Search and switch' })).toBeNull();
    expect(
      within(nav())
        .getAllByRole('button')
        .slice(-2)
        .map((b) => b.getAttribute('aria-label')),
    ).toEqual(['History, archived spaces', 'Settings']);
    await userEvent.click(
      within(screen.getByTestId('titlebar')).getByRole('button', { name: 'Fold the sidebar to the rail' }),
    );
    expect(useUi.getState().sidebar.space).toBe('rail');
    expect(useUi.getState().sidebar.home).toBeUndefined();
    // The rail: the views, then each open space by its initials and state, then the foot.
    expect(within(nav()).queryByText('Yearly price shown as monthly')).toBeNull();
    expect(
      within(nav())
        .getAllByRole('button')
        .slice(-2)
        .map((b) => b.getAttribute('aria-label')),
    ).toEqual(['History, archived spaces', 'Settings']);
    expect(
      within(screen.getByTestId('titlebar')).getByRole('button', { name: 'Open the sidebar' }),
    ).toBeTruthy();
  });

  it('hides a turned-off feature everywhere and leaves its view', async () => {
    render(<App />);
    await userEvent.click(within(nav()).getByRole('button', { name: /^Code Review/ }));
    act(() => useUi.getState().setFeature('reviews', false));
    expect(within(nav()).queryByRole('button', { name: /^Code Review/ })).toBeNull();
    expect(screen.getByRole('heading', { level: 1, name: 'Home' })).toBeTruthy();
    act(() => useUi.getState().go({ view: 'reviews' }));
    expect(screen.getByRole('heading', { level: 1, name: 'Home' })).toBeTruthy();
  });

  it('turns features on and off from Settings', async () => {
    render(<App />);
    act(() => useUi.getState().go({ view: 'settings' }));
    const work = screen.getByRole('switch', { name: 'Work and queue' });
    expect(work.getAttribute('aria-checked')).toBe('true');
    await userEvent.click(work);
    expect(useUi.getState().features.work).toBe(false);
    expect(within(nav()).queryByRole('button', { name: 'Work' })).toBeNull();
  });
});

describe('sidebar', () => {
  it('folds finished spaces into a done row and opens it', async () => {
    render(<App />);
    expect(within(nav()).queryByRole('button', { name: /Onboarding checklist/ })).toBeNull();
    await userEvent.click(within(nav()).getByRole('button', { name: '2 done' }));
    expect(within(nav()).getByRole('button', { name: /Onboarding checklist, Merged/ })).toBeTruthy();
  });

  it('groups spaces by state and folds a project shut', async () => {
    render(<App />);
    // The chevron folds; the row itself opens the project's page.
    const web = within(nav()).getByRole('button', { name: "Hide web's spaces" });
    await userEvent.click(web);
    expect(web.getAttribute('aria-expanded')).toBe('false');
    expect(useUi.getState().route).toEqual({ view: 'home' });
    await userEvent.click(within(nav()).getByRole('button', { name: /^web/ }));
    expect(useUi.getState().route).toMatchObject({ project: 'web', tab: 'overview' });
    await userEvent.click(within(nav()).getByRole('button', { name: 'Group by state' }));
    expect(useUi.getState().navGroup).toBe('state');
    expect(within(nav()).getByText('Needs you')).toBeTruthy();
    expect(within(nav()).getByText('In review')).toBeTruthy();
  });

  it("never folds the current space's project, so its row stays in view", async () => {
    render(<App />);
    await userEvent.click(within(nav()).getByRole('button', { name: "Hide web's spaces" }));
    const webSpace = useWorkspace
      .getState()
      .spaces.find((x) => x.projectId === 'web' && x.status !== 'done')!;
    act(() => useUi.getState().go({ space: webSpace.id }));
    // Still folded in the store, but open while it holds the space you're in.
    expect(useUi.getState().closedProjects).toContain('web');
    // A space opens with the sidebar folded to the rail: open it to see the projects.
    await userEvent.click(
      within(screen.getByTestId('titlebar')).getByRole('button', { name: 'Open the sidebar' }),
    );
    expect(
      within(nav()).getByRole('button', { name: "Hide web's spaces" }).getAttribute('aria-expanded'),
    ).toBe('true');
    expect(within(nav()).getByRole('button', { name: new RegExp(`^${webSpace.title}`) })).toBeTruthy();
  });

  it('shows state groups as headers and spaces as items', async () => {
    useUi.setState({ navGroup: 'state' });
    render(<App />);
    // A header is a button with its label, a count and a fold, never a space row.
    const turn = within(nav()).getByRole('button', { name: /^Needs you, \d+ spaces?$/ });
    expect(turn.getAttribute('aria-expanded')).toBe('true');
    const group = within(nav()).getByRole('group', { name: 'Needs you' });
    // Grouped by state, a row names its project and state under the title.
    const row = within(group).getByRole('button', { name: /Plan limits on the pricing page/ });
    expect(row.textContent).toContain('web, Needs you');
    await userEvent.click(turn);
    expect(turn.getAttribute('aria-expanded')).toBe('false');
    expect(within(group).queryByRole('button', { name: /Plan limits on the pricing page/ })).toBeNull();
    expect(useUi.getState().closedGroups).toEqual(['state:needs']);
    // By project, a row says its state, or its agent's status line when it keeps one.
    act(() => useUi.setState({ navGroup: 'project' }));
    const byProject = within(nav()).getByRole('button', { name: /Yearly price shown as monthly/ });
    expect(byProject.textContent).toContain('Tests for the toggle');
    const plain = within(nav()).getByRole('button', { name: /Plan limits on the pricing page/ });
    expect(plain.textContent).toContain('Needs you');
    expect(byProject.textContent).not.toContain('web,');
  });

  it('opens a space from the rail', async () => {
    act(() => useUi.getState().go({ space: 'yearly' }));
    render(<App />);
    await userEvent.click(within(nav()).getByRole('button', { name: /^Touch drag between columns,/ }));
    expect(useUi.getState().route).toEqual({ space: 'touch' });
  });
});

describe('views', () => {
  it('switches Home between Chat and Overview', async () => {
    render(<App />);
    // Without the engine, Home shows the mock's sample conversation.
    expect(await screen.findByText('Brief handed to the space')).toBeTruthy();
    await userEvent.click(screen.getByRole('tab', { name: 'Overview' }));
    expect(await screen.findByRole('region', { name: 'Needs you' })).toBeTruthy();
  });

  it('lists the settings sections and finds a feature by its words', async () => {
    act(() => useUi.getState().go({ view: 'settings' }));
    render(<App />);
    const sections = screen.getByRole('navigation', { name: 'Settings sections' });
    await userEvent.click(within(sections).getByRole('button', { name: 'Appearance' }));
    expect(screen.getByRole('heading', { name: 'Appearance' })).toBeTruthy();
    expect(screen.getByText('Open Strukt connected to its engine to change the theme.')).toBeTruthy();
    expect(screen.getByText(/It changes once Strukt is connected to its engine/)).toBeTruthy();
    await userEvent.type(screen.getByRole('searchbox', { name: 'Search settings' }), 'planes');
    expect(screen.getByRole('switch', { name: 'Travel mode' })).toBeTruthy();
    expect(screen.queryByRole('switch', { name: 'Home' })).toBeNull();
  });

  it("says a full context once in the Editor's AI panel: the ring, not a box too", async () => {
    act(() => useUi.getState().go({ space: 'waitlist' }));
    render(<App />);
    const panel = await screen.findByTestId('conversation-panel');
    expect(await within(panel).findByLabelText('Context 76% full')).toBeTruthy();
    expect(within(panel).queryByText(/Context is \d+% full/)).toBeNull();
  });

  it("hides and shows a space's right panel", async () => {
    act(() => useUi.getState().go({ space: 'yearly' }));
    render(<App />);
    expect(await screen.findByTestId('conversation-panel')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Hide the side panel' }));
    expect(screen.queryByTestId('conversation-panel')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Show the side panel' }));
    expect(await screen.findByTestId('conversation-panel')).toBeTruthy();
    // One header row: the panel's tabs, New Ask tab and Close the side panel, no agent tab row.
    expect(screen.queryByRole('tablist', { name: 'Agents' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Close the side panel' }));
    expect(screen.queryByTestId('conversation-panel')).toBeNull();
  });
});

describe('keyboard', () => {
  it('opens the switcher with ⌘K and jumps to a space with the keyboard', async () => {
    render(<App />);
    fireEvent.keyDown(window, { key: 'k', metaKey: true });
    const input = await screen.findByRole('combobox', { name: 'Search or run a command' });
    await userEvent.type(input, 'waitlist endpoint');
    expect(screen.getAllByRole('option')).toHaveLength(1);
    await userEvent.keyboard('{Enter}');
    expect(useUi.getState().route).toEqual({ space: 'waitlist' });
  });

  it('toggles focus mode with ⌘. and the sidebar with ⌘B', () => {
    render(<App />);
    fireEvent.keyDown(window, { key: '.', metaKey: true });
    expect(useUi.getState().focus).toBe(true);
    expect(screen.queryByRole('navigation', { name: 'Main' })).toBeNull();
    // In focus mode ⌘B floats the sidebar in instead of changing its mode.
    fireEvent.keyDown(window, { key: 'b', metaKey: true });
    expect(screen.getByRole('navigation', { name: 'Main' })).toBeTruthy();
    expect(useUi.getState().sidebar.home).toBeUndefined();
    fireEvent.keyDown(window, { key: '.', metaKey: true });
    fireEvent.keyDown(window, { key: 'b', metaKey: true });
    expect(useUi.getState().sidebar.home).toBe('rail');
  });

  it('jumps to the nth space with ⌃1 to ⌃9', () => {
    render(<App />);
    fireEvent.keyDown(window, { key: '3', ctrlKey: true });
    expect(useUi.getState().route).toEqual({ space: 'waitlist' });
  });

  it("leaves VS Code's ⌘⇧P alone", () => {
    render(<App />);
    const e = new KeyboardEvent('keydown', { key: 'p', metaKey: true, shiftKey: true, cancelable: true });
    window.dispatchEvent(e);
    expect(e.defaultPrevented).toBe(false);
  });
});
