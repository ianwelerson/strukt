/**
 * A space's row in the sidebar says where its work is: its state, and the PR once it has one.
 */
import { cleanup, render, screen, within } from '@testing-library/react';
import { DEFAULT_FEATURES } from '@strukt/shared/browser';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { App } from '../src/App';
import { STATUS_LABEL } from '../src/data/sample';
import { useWorkspace } from '../src/data/workspace';
import { useUi } from '../src/store';

let before: ReturnType<typeof useWorkspace.getState>['spaces'];
beforeEach(() => {
  localStorage.clear();
  before = useWorkspace.getState().spaces;
  useUi.setState({
    route: { view: 'home' },
    sidebar: { home: 'expanded' },
    navGroup: 'project',
    peek: false,
    focus: false,
    switcherOpen: false,
    features: { ...DEFAULT_FEATURES },
  });
});
afterEach(() => {
  useWorkspace.setState({ spaces: before });
  cleanup();
});

describe('a space row', () => {
  it('shows the state, then the PR once there is one', () => {
    const [first, ...rest] = before;
    useWorkspace.setState({ spaces: [{ ...first!, title: 'Branch only', statusLine: undefined }, ...rest] });
    const { unmount } = render(<App />);
    const row = within(screen.getByRole('navigation', { name: 'Main' })).getByRole('button', {
      name: /^Branch only/,
    });
    expect(row.textContent).toContain(STATUS_LABEL[first!.status]);
    expect(row.textContent).not.toContain('PR');
    unmount();

    useWorkspace.setState({
      spaces: [
        { ...first!, title: 'With a PR', engine: { ...first!.engine, pr: { key: '#12' } } as never },
        ...rest,
      ],
    });
    render(<App />);
    const withPr = within(screen.getByRole('navigation', { name: 'Main' })).getByRole('button', {
      name: /^With a PR/,
    });
    expect(withPr.textContent).toContain('PR #12');
    expect(withPr.textContent).not.toContain(first!.branch);
    expect(withPr.textContent).not.toContain('undefined');
  });
});

describe('rail avatars', () => {
  it('sets the initials in dark ink on a light project color and light on a dark one', async () => {
    const { avatarInk } = await import('../src/shell/Avatar');
    const { contrast } = await import('@strukt/ui-kit');
    // The sample's teal and purple read in dark ink: white on them is under 3:1.
    expect(avatarInk('#3fb6a8')).toBe('var(--fill-ink)');
    expect(avatarInk('#c678dd')).toBe('var(--fill-ink)');
    expect(contrast('#3fb6a8', '#15181c')).toBeGreaterThan(4.5);
    expect(contrast('#c678dd', '#15181c')).toBeGreaterThan(4.5);
    expect(avatarInk('#1d3557')).toBe('var(--on-accent)');
    expect(avatarInk('teal')).toBe('var(--fg-hi)');
  });

  it('sets the same ink on every project avatar, so the letter reads in light themes too', async () => {
    const { ProjectAvatar } = await import('../src/shell/Avatar');
    const { container } = render(<ProjectAvatar project={{ letter: 'W', color: '#3fb6a8' }} />);
    const avatar = container.firstElementChild as HTMLElement;
    expect(avatar.style.getPropertyValue('--avatar-ink')).toBe('var(--fill-ink)');
    cleanup();
    const dark = render(<ProjectAvatar project={{ letter: 'D', color: '#1d3557' }} />);
    expect((dark.container.firstElementChild as HTMLElement).style.getPropertyValue('--avatar-ink')).toBe(
      'var(--on-accent)',
    );
  });
});

describe('project avatars', () => {
  it('set their letter in the same ink as the rail, by the project color', async () => {
    const { ProjectAvatar } = await import('../src/shell/Avatar');
    const { container } = render(<ProjectAvatar project={{ letter: 'A', color: '#3fb6a8' }} />);
    const el = container.firstElementChild as HTMLElement;
    expect(el.style.getPropertyValue('--avatar-ink')).toBe('var(--fill-ink)');
  });
});

describe('need-you counts in words', () => {
  it('say one needs you and several need you', async () => {
    const { needYou } = await import('../src/shell/Sidebar');
    expect(needYou(1)).toBe('1 needs you');
    expect(needYou(3)).toBe('3 need you');
  });
});
