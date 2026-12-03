/**
 * Today in the app (D36.15): Home opens on the brief with the plan and the next meeting, Approve
 * asks first and then the plan says Approved, the meeting dialog and the standup render, and no
 * screen shows undefined, NaN or [object Object].
 */
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createFakeCalendar } from '@strukt/providers/testing';
import { DEFAULT_FEATURES } from '@strukt/shared/browser';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { App } from '../src/App';
import { useWorkspace } from '../src/data/workspace';
import { useUi } from '../src/store';
import { endDayBody } from '../src/today/TodayOverview';
import { useToday } from '../src/today/useToday';
import { startTestEngine, type TestEngine } from './engine';

let engine: TestEngine | undefined;
// A Tuesday at 08:00 in New York, so there is a work day to plan whatever day the tests run.
const NOW = Date.parse('2026-12-01T13:00:00Z');
const clock = { now: () => NOW, zone: () => 'America/New_York' };

beforeEach(() => {
  localStorage.clear();
  useUi.setState({
    route: { view: 'home' },
    sidebar: { space: 'rail' },
    focus: false,
    switcherOpen: false,
    features: { ...DEFAULT_FEATURES, today: true },
    dialog: null,
  });
  useToday.setState({ view: null, focus: null, error: null, endDayOffered: false });
});
afterEach(async () => {
  await engine?.close();
  engine = undefined;
});

const clean = (el: HTMLElement) =>
  expect(el.textContent ?? '').not.toMatch(/undefined|NaN|\[object Object\]/);

describe('Today in Home', () => {
  it('shows the brief, the next meeting and the plan, and Approve asks first', async () => {
    const fake = createFakeCalendar({
      events: [
        {
          uid: 'planning',
          title: 'Planning',
          start: NOW + 3 * 3_600_000,
          end: NOW + 4 * 3_600_000,
          joinUrl: 'https://meet.google.com/abc-defg-hij',
        },
      ],
    });
    engine = startTestEngine({ today: { calendarProvider: () => fake, clock } });
    engine.core.settings.set({ key: 'features.today', value: true });
    await engine.core.calendar.addAddress({ name: 'Work', address: 'https://calendar.example.com/x.ics' });
    await engine.core.calendar.sync();
    // A queued brief the plan can start before the meeting.
    engine.core.queue.addBrief({ title: 'Rate limits', projectId: engine.projectId });
    const { container } = render(<App />);
    await waitFor(() => expect(useWorkspace.getState().source).toBe('engine'));
    const welcome = await screen.findByRole('region', { name: 'Welcome' }, { timeout: 8000 });
    expect(within(welcome).getByRole('heading', { level: 1 }).textContent).toMatch(
      /^Good (morning|afternoon|evening)\.$/,
    );
    expect(within(welcome).getByText(/1 meeting/)).toBeTruthy();
    const next = await screen.findByRole('region', { name: 'Next meeting' });
    expect(within(next).getByText('Planning')).toBeTruthy();
    expect(within(next).getByRole('button', { name: 'Join' })).toBeTruthy();
    const cal = await screen.findByRole('region', { name: 'Today’s calendar' });
    expect(within(cal).getByText('Start Rate limits')).toBeTruthy();
    expect(within(cal).getByText(/From Work|From your calendar|From calendar/)).toBeTruthy();
    clean(container);
    const user = userEvent.setup();
    await user.click(within(cal).getByRole('button', { name: 'Approve…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Start 1 agent today?' });
    expect(within(dialog).getByText(/Rate limits at/)).toBeTruthy();
    await user.click(within(dialog).getByRole('button', { name: 'Approve 1 start' }));
    await waitFor(() =>
      expect(
        within(screen.getByRole('region', { name: 'Today’s calendar' })).getByText('Starts approved'),
      ).toBeTruthy(),
    );
    expect(screen.getByRole('separator', { name: 'Everything else' })).toBeTruthy();
    clean(container);
  }, 20_000);

  it('writes the standup update in the meeting card, and opens a meeting’s prep', async () => {
    const fake = createFakeCalendar({
      events: [
        {
          uid: 'standup',
          title: 'Team standup',
          start: NOW + 1_800_000,
          end: NOW + 2_700_000,
          joinUrl: 'https://meet.google.com/abc-defg-hij',
        },
        { uid: 'sync', title: 'Sync on ENG-4', start: NOW + 3_600_000, end: NOW + 5_400_000 },
      ],
    });
    engine = startTestEngine({ today: { calendarProvider: () => fake, clock } });
    engine.core.settings.set({ key: 'features.today', value: true });
    engine.core.settings.set({ key: 'you.name', value: 'Sam' });
    await engine.core.calendar.addAddress({ name: 'Work', address: 'https://calendar.example.com/x.ics' });
    await engine.core.calendar.sync();
    const { container } = render(<App />);
    await waitFor(() => expect(useWorkspace.getState().source).toBe('engine'));
    const welcome = await screen.findByRole('region', { name: 'Welcome' }, { timeout: 8000 });
    expect(within(welcome).getByRole('heading', { level: 1 }).textContent).toMatch(/, Sam\.$/);
    const next = await screen.findByRole('region', { name: 'Next meeting' });
    const user = userEvent.setup();
    await user.click(within(next).getByRole('button', { name: 'Write my update' }));
    await waitFor(() => expect(within(next).getByText('Your update')).toBeTruthy());
    expect(within(next).getByText('Yesterday')).toBeTruthy();
    expect(within(next).getByRole('button', { name: 'Copy' })).toBeTruthy();
    clean(container);
    // The whole standup, with its format picker, opens from the welcome.
    await user.click(within(welcome).getByRole('button', { name: 'Standup' }));
    const standup = await screen.findByRole('dialog', { name: 'Standup' });
    clean(standup);
    act(() => useUi.getState().openDialog(null));
    act(() => useUi.getState().openDialog({ kind: 'meeting', uid: 'sync' }));
    const meeting = await screen.findByRole('dialog', { name: 'Sync on ENG-4' });
    expect(within(meeting).getByText('What it’s about')).toBeTruthy();
    clean(container);
  }, 20_000);

  it('asks to connect a calendar, and Hide keeps the card away until Settings brings it back', async () => {
    engine = startTestEngine({ today: { clock } });
    engine.core.settings.set({ key: 'features.today', value: true });
    const { container } = render(<App />);
    await waitFor(() => expect(useWorkspace.getState().source).toBe('engine'));
    const card = await screen.findByRole('region', { name: 'Connect your calendar' }, { timeout: 8000 });
    expect(screen.queryByRole('region', { name: 'Today’s calendar' })).toBeNull();
    expect(
      within(screen.getByRole('region', { name: 'Welcome' })).queryByText(/meetings|to focus/),
    ).toBeNull();
    expect(screen.getByRole('region', { name: 'See who mentions you' })).toBeTruthy();
    clean(container);
    const user = userEvent.setup();
    await user.click(within(card).getByRole('button', { name: 'Hide' }));
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Connect your calendar' })).toBeNull());
    expect(engine.core.settings.get()['today.hiddenCards']).toEqual(['calendar']);
  }, 20_000);

  it('takes the engine’s feature switches when it connects, so Today set from the CLI shows', async () => {
    useUi.setState({ features: { ...DEFAULT_FEATURES, today: false } });
    engine = startTestEngine({ today: { clock } });
    engine.core.settings.set({ key: 'features.today', value: true });
    render(<App />);
    await waitFor(() => expect(useWorkspace.getState().source).toBe('engine'));
    expect(await screen.findByRole('region', { name: 'Welcome' }, { timeout: 8000 })).toBeTruthy();
    expect(useUi.getState().features.today).toBe(true);
  }, 20_000);
});

describe('End the day card', () => {
  it('says how much waits in the Outbox', () => {
    expect(endDayBody(0)).toBe(
      'Close what’s done and pick tomorrow’s first item. Nothing waits in the Outbox.',
    );
    expect(endDayBody(1)).toContain('the one thing waiting in the Outbox');
    expect(endDayBody(3)).toContain('the 3 things waiting in the Outbox');
  });
});
