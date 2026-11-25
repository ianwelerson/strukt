/**
 * One source for each count (data/counts): Needs you, Work slots, Queued and the spaces by
 * state read the same in the sidebar, the status bar, the switcher, Home's Overview, Activity
 * and Work, from one state.
 */
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { DEFAULT_FEATURES } from '@strukt/shared/browser';
import { beforeEach, describe, expect, it } from 'vitest';
import { App } from '../src/App';
import { describeNeeds, needsYouCount, stateCounts } from '../src/data/counts';
import { useGovernor } from '../src/data/governor';
import { SPACES, type Space } from '../src/data/sample';
import { useWorkspace } from '../src/data/workspace';
import { useUi } from '../src/store';

const QUEUE = [
  { id: 'que_1', title: 'Rate-limit the login endpoint', projectId: 'api', position: 0 },
  { id: 'que_2', title: 'Changelog page for 0.9', projectId: 'strukt', position: 1 },
];

beforeEach(() => {
  localStorage.clear();
  act(() => {
    useUi.setState({
      route: { view: 'home' },
      sidebar: {},
      peek: false,
      focus: false,
      switcherOpen: false,
      features: { ...DEFAULT_FEATURES },
      navGroup: 'project',
      navScope: 'all',
      homeTab: 'overview',
      dialog: null,
    });
    // "waitlist" asks with two cards; "yearly" is working but holds a question too.
    useWorkspace.setState({ spaces: SPACES, needsYou: { waitlist: 2, yearly: 1 }, queue: QUEUE });
    const status = useGovernor.getState().status;
    useGovernor.setState({ status: { ...status, slots: { ...status.slots, used: 2, capacity: 4 } } });
  });
});

describe('counts', () => {
  it('counts spaces, not cards, and says what it counted', () => {
    const n = needsYouCount(SPACES, { waitlist: 2, yearly: 1 });
    // Plan limits (its turn ended) and the failed setup of Waitlist export need you too.
    expect(n).toEqual({ spaces: 4, cards: 5 });
    expect(describeNeeds(n)).toBe('5 cards in 4 spaces');
    expect(describeNeeds({ spaces: 0, cards: 0 })).toBe('Nothing waits on you');
    // The sample sheet: Rate-limit, Plan limits and the failed setup of Waitlist export.
    expect(stateCounts(SPACES, {})).toEqual({ working: 3, settingUp: 1, needsYou: 3, inReview: 2 });
    // A space setting up counts as working, and on its own too.
    const setup = { ...SPACES[0]!, id: 'setup-1', status: 'setup' as const };
    expect(stateCounts([...SPACES, setup], {})).toMatchObject({ working: 4, settingUp: 2 });
  });

  it('counts a PR closed without merging under Needs you, not In review', () => {
    const prStatus = {
      number: 9,
      url: 'https://fakehost.invalid/acme/board/pull/9',
      state: 'closed' as const,
      draft: false,
      review: 'none' as const,
      checks: 'none' as const,
    };
    const review = SPACES.find((s) => s.status === 'review')!;
    const closed: Space = { ...review, id: 'closed-1', engine: { prStatus } as NonNullable<Space['engine']> };
    const before = stateCounts(SPACES, {});
    expect(stateCounts([...SPACES, closed], {})).toEqual({
      ...before,
      needsYou: before.needsYou + 1,
      inReview: before.inReview,
    });
    expect(needsYouCount([closed], {})).toEqual({ spaces: 1, cards: 1 });
  });

  it('shows the same numbers on every surface', async () => {
    render(<App />);
    const nav = screen.getByRole('navigation', { name: 'Main' });
    const status = screen.getByRole('contentinfo', { name: 'Status' });
    const vitals = within(screen.getByRole('list', { name: 'Right now' }));

    // Needs you: 4 spaces, 5 cards.
    expect(within(nav).getByRole('button', { name: 'Home, 4 need you' })).toBeTruthy();
    expect(within(status).getByTitle('Spaces that need you').textContent).toBe('4 Needs you');
    // Running counts spaces working or setting up: the same count everywhere.
    expect(within(status).getByText('3 of 4 running')).toBeTruthy();
    // The vital counts spaces, the same as the sidebar and the status bar.
    expect(vitals.getByText('Spaces need you').parentElement?.textContent).toBe('4Spaces need you');

    // Work slots: 2 of 4.
    expect(vitals.getByText('Running').parentElement?.textContent).toBe('3 of 4Running');

    // Queued: 2 waiting, in the sidebar and on Home, each with its row.
    expect(within(nav).getByText('2 queued')).toBeTruthy();
    const queuedItems = within(screen.getByRole('region', { name: 'Queued' }));
    expect(queuedItems.getByRole('heading', { name: 'Queued' }).nextElementSibling?.textContent).toBe('2');
    expect(queuedItems.getByText('Rate-limit the login endpoint')).toBeTruthy();
    expect(queuedItems.getByText('Changelog page for 0.9')).toBeTruthy();

    // Open spaces: Home's count.
    const open = SPACES.filter((s) => s.status !== 'done').length;
    const spacesPanel = within(screen.getByRole('region', { name: 'Spaces' }));
    expect(spacesPanel.getByRole('heading', { name: 'Spaces' }).nextElementSibling?.textContent).toBe(
      String(open),
    );

    // Activity: the same slots and queue.
    await userEvent.click(within(nav).getByRole('button', { name: 'Activity' }));
    await waitFor(() => expect(screen.getByText('2 / 4')).toBeTruthy());
    expect(within(status).getByText('3 of 4 running')).toBeTruthy();

    // Work: the same slots, and the queue holds the same items.
    await userEvent.click(within(nav).getByRole('button', { name: 'Work' }));
    expect(await screen.findByText('2 of 4 slots in use, sized by memory')).toBeTruthy();
    const column = await screen.findByRole('region', { name: 'Queued' });
    expect(within(column).getByText('Rate-limit the login endpoint')).toBeTruthy();
    expect(within(column).getByText('Changelog page for 0.9')).toBeTruthy();
  });

  it('agrees with itself on the sample sheet: 3 spaces need you everywhere', async () => {
    act(() => useWorkspace.setState({ needsYou: {} }));
    render(<App />);
    const nav = screen.getByRole('navigation', { name: 'Main' });
    const status = screen.getByRole('contentinfo', { name: 'Status' });
    const vitals = within(screen.getByRole('list', { name: 'Right now' }));
    expect(within(nav).getByRole('button', { name: 'Home, 3 need you' })).toBeTruthy();
    expect(within(status).getByTitle('Spaces that need you').textContent).toBe('3 Needs you');
    expect(vitals.getByText('Spaces need you').parentElement?.textContent).toBe('3Spaces need you');
    // Home's list has a row for each of the three, card or not.
    const fromSpaces = await screen.findByRole('group', { name: 'From your spaces, 3' });
    for (const title of [
      'Where should rate-limit counters live?',
      'Plan limits on the pricing page',
      'Waitlist export as CSV',
    ])
      expect(within(fromSpaces).getByText(title)).toBeTruthy();
    // The paused space says paused, not Needs you.
    const governor = screen.getAllByRole('button', { name: /^Prototype the memory governor, / })[0]!;
    expect(governor.getAttribute('aria-label')).toContain('Paused for memory');
    // The switcher's Needs you group holds the same three, the failed setup with them.
    act(() => useUi.setState({ switcherOpen: true }));
    const switcher = await screen.findByRole('dialog');
    // Group headings are the list's presentation rows.
    const heads = [...switcher.querySelectorAll('li[role="presentation"]')];
    const needsHead = heads.find((h) => /^needs you$/i.test(h.textContent?.trim() ?? ''))!;
    const nextHead = heads[heads.indexOf(needsHead) + 1]!;
    const inNeeds = [
      'Rate-limit the waitlist endpoint',
      'Plan limits on the pricing page',
      'Waitlist export as CSV',
    ];
    for (const title of inNeeds) {
      const row = within(switcher).getByText(title);
      expect(needsHead.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(row.compareDocumentPosition(nextHead) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
  });

  it("opens Home's Needs you from the status bar, even when Chat was open last", async () => {
    act(() => useUi.setState({ route: { view: 'activity' }, homeTab: 'chat' }));
    render(<App />);
    const status = screen.getByRole('contentinfo', { name: 'Status' });
    await userEvent.click(within(status).getByTitle('Spaces that need you'));
    expect(useUi.getState().route).toEqual({ view: 'home' });
    expect(useUi.getState().homeTab).toBe('overview');
    expect(await screen.findByRole('region', { name: 'Needs you' })).toBeTruthy();
  });

  it("waits for the app to dismiss a card, as Queued's Start now does", async () => {
    render(<App />);
    const needs = await screen.findByRole('region', { name: 'Needs you' });
    const dismiss = await within(needs).findByRole('button', { name: 'Dismiss' });
    expect((dismiss as HTMLButtonElement).disabled).toBe(true);
  });

  it('offers Add to queue when nothing waits', async () => {
    act(() => useWorkspace.setState({ queue: [] }));
    render(<App />);
    const queuedItems = within(screen.getByRole('region', { name: 'Queued' }));
    expect(queuedItems.getByText('The queue is empty')).toBeTruthy();
    await userEvent.click(queuedItems.getByRole('button', { name: 'Add to queue' }));
    expect(useUi.getState().dialog).toEqual({ kind: 'queue', mode: 'brief' });
  });
});
