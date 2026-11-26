/**
 * Window v3's sidebar: each row follows its space's real state with its own icon, the grouped
 * sidebar puts every state in a group, the scope chip, and rows while the engine is stopped.
 */
import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { DEFAULT_FEATURES } from '@strukt/shared/browser';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { App } from '../src/App';
import { useSignIns } from '../src/data/spaceState';
import { useWorkspace } from '../src/data/workspace';
import { useUi } from '../src/store';
import { useTravel } from '../src/travel/useTravel';

const travel = useTravel.getState().status;
let spaces: ReturnType<typeof useWorkspace.getState>['spaces'];

beforeEach(() => {
  localStorage.clear();
  spaces = useWorkspace.getState().spaces;
  useUi.setState({
    route: { view: 'home' },
    sidebar: {},
    navGroup: 'project',
    navScope: 'all',
    closedGroups: [],
    closedProjects: [],
    peek: false,
    focus: false,
    features: { ...DEFAULT_FEATURES },
    hiddenNav: [],
  });
});
afterEach(() => {
  useWorkspace.setState({ spaces, engine: 'browser' });
  useTravel.setState({ status: travel });
  useSignIns.setState({ failed: {} });
});

const nav = () => within(screen.getByRole('navigation', { name: 'Main' }));
const row = (title: RegExp) => nav().getByRole('button', { name: title });
const mark = (el: HTMLElement) => el.querySelector('[role="img"]')?.getAttribute('aria-label');

describe('row states', () => {
  it('follow the space: memory, usage, offline and sign-in each have their own word and icon', () => {
    useTravel.setState({
      status: {
        ...travel,
        held: [
          { spaceId: 'yearly', hold: { reason: 'memory', level: 'critical' } },
          {
            spaceId: 'limits',
            hold: {
              reason: 'usage_limit',
              provider: 'claude',
              limit: '5-hour',
              until: 0,
              resetsAt: null,
              unlimited: false,
            },
          },
          { spaceId: 'waitlist', hold: { reason: 'offline' } },
        ],
      },
    });
    useSignIns.getState().set('governor', true);
    render(<App />);
    expect(mark(row(/^Yearly price shown as monthly/))).toBe('Paused for memory');
    expect(mark(row(/^Plan limits on the pricing page/))).toBe('Paused for usage');
    expect(mark(row(/^Rate-limit the waitlist endpoint/))).toBe('Offline');
    expect(mark(row(/^Prototype the memory governor/))).toBe('Sign-in failed');
    // Each state draws a different icon.
    const icons = ['Yearly', 'Plan limits', 'Rate-limit', 'Prototype'].map(
      (t) =>
        row(new RegExp(`^${t}`))
          .querySelector('svg')
          ?.getAttribute('class') ?? '',
    );
    expect(new Set(icons.map((c) => c.split(' ').find((x) => x.startsWith('lucide-'))))).toHaveProperty(
      'size',
      4,
    );
  });

  it('say setting up, setup failed and PR open, never "Your turn" or "Running"', () => {
    const [a, b, ...rest] = spaces;
    useWorkspace.setState({
      spaces: [{ ...a!, status: 'setup' }, { ...b!, status: 'blocked' }, ...rest],
    });
    render(<App />);
    expect(mark(row(new RegExp(`^${a!.title}`)))).toBe('Setting up');
    expect(mark(row(new RegExp(`^${b!.title}`)))).toBe('Setup failed');
    expect(mark(row(/^Touch drag between columns/))).toBe('PR open');
    const text = screen.getByRole('navigation', { name: 'Main' }).textContent ?? '';
    expect(text).not.toContain('Your turn');
    expect(text).not.toMatch(/\bRunning\b/);
  });

  it('wait for the engine while it is stopped, with no live state and no counts', () => {
    render(<App />);
    act(() => useWorkspace.setState({ engine: 'connecting' }));
    const r = row(/^Yearly price shown as monthly/);
    expect(r.textContent).toContain('Waits for the engine');
    expect(r.textContent).not.toContain('Working');
    // The views claim no counts either.
    expect(nav().getByRole('button', { name: 'Work' }).textContent).toBe('Work');
    expect(nav().getByRole('button', { name: 'Home' }).textContent).toBe('Home');
    expect(within(r).queryByText('1')).toBeNull();
  });

  it('say cached rows are as of the last engine contact, with still marks', () => {
    const at = new Date(2026, 10, 23, 14, 52).getTime();
    render(<App />);
    act(() => useWorkspace.setState({ engine: 'offline', lastContact: at }));
    const working = row(/^Yearly price shown as monthly/);
    expect(working.textContent).toContain('Waits for the engine');
    expect(mark(working)).toBe('Waits for the engine');
    const pr = row(/^Touch drag between columns/);
    expect(pr.textContent).toContain('As of 14:52, PR open');
    expect(row(/^Plan limits on the pricing page/).textContent).toContain('As of 14:52, needs you');
    expect(pr.className).toMatch(/srowStopped/);
  });

  it('label the rail the same way while the engine is stopped', () => {
    useUi.setState({ sidebar: { home: 'rail' } });
    const at = new Date(2026, 10, 23, 14, 52).getTime();
    render(<App />);
    act(() => useWorkspace.setState({ engine: 'offline', lastContact: at }));
    expect(
      nav().getByRole('button', { name: 'Yearly price shown as monthly, Waits for the engine' }),
    ).toBeTruthy();
    expect(nav().getByRole('button', { name: /^Touch drag between columns, As of 14:52/ })).toBeTruthy();
  });
});

describe('grouped by state', () => {
  it('puts sign-in failed under Needs you and offline under Paused, with Done last', () => {
    useUi.setState({ navGroup: 'state' });
    useTravel.setState({ status: { ...travel, held: [{ spaceId: 'yearly', hold: { reason: 'offline' } }] } });
    useSignIns.getState().set('touch', true);
    render(<App />);
    const needs = within(nav().getByRole('group', { name: 'Needs you' }));
    expect(needs.getByRole('button', { name: /^Touch drag between columns/ })).toBeTruthy();
    const paused = within(nav().getByRole('group', { name: 'Paused' }));
    expect(paused.getByRole('button', { name: /^Yearly price shown as monthly/ })).toBeTruthy();
    expect(nav().getByRole('group', { name: 'Done' })).toBeTruthy();
  });
});

describe('scoped to one project', () => {
  it('shows a chip that goes back to every project', async () => {
    useUi.setState({ navScope: 'web' });
    render(<App />);
    expect(nav().queryByRole('button', { name: /^Rate-limit the waitlist endpoint/ })).toBeNull();
    await userEvent.click(nav().getByRole('button', { name: 'Show all projects' }));
    expect(useUi.getState().navScope).toBe('all');
    expect(nav().getByRole('button', { name: /^Rate-limit the waitlist endpoint/ })).toBeTruthy();
  });

  it("leaves the project's name off each row while scoped to it", () => {
    const meta = (el: HTMLElement) => el.querySelector('[class*="subText"]')?.textContent ?? '';
    useUi.setState({ navGroup: 'state' });
    const { unmount } = render(<App />);
    // Grouped by state across projects, each row names its project.
    expect(meta(row(/^Yearly price shown as monthly/))).toMatch(/^web, /);
    unmount();
    useUi.setState({ navScope: 'web' });
    render(<App />);
    const rows = nav()
      .getAllByRole('button')
      .filter((b) => b.querySelector('[class*="subText"]'));
    expect(rows.length).toBeGreaterThan(1);
    for (const r of rows) {
      expect(meta(r)).not.toMatch(/^web, /);
      expect(r.getAttribute('aria-label')).not.toContain('web, ');
    }
  });
});

describe('on Settings', () => {
  it('shows only its sections, with no footer icons', () => {
    useUi.setState({ route: { view: 'settings' } });
    render(<App />);
    expect(nav().getByRole('button', { name: /Close settings/ })).toBeTruthy();
    expect(nav().queryByRole('button', { name: 'History, archived spaces' })).toBeNull();
    expect(nav().queryByRole('button', { name: 'Help' })).toBeNull();
  });
});

describe('features that are off', () => {
  it('leave no entry in the sidebar', () => {
    useUi.setState({
      features: { ...DEFAULT_FEATURES, home: false, work: false, reviews: false, skills: false },
      route: { view: 'mcp' },
    });
    render(<App />);
    for (const name of [/^Home/, 'Work', /^Code Review/, 'Skills'])
      expect(nav().queryByRole('button', { name })).toBeNull();
    expect(
      within(screen.getByTestId('titlebar')).getByRole('button', { name: 'Search and switch' }),
    ).toBeTruthy();
    expect(document.body.textContent).not.toContain('undefined');
  });
});
