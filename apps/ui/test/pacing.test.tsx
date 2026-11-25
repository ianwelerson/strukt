/**
 * Pace work by memory and priority spaces (ADR 0038), end to end through the real engine: the
 * setting asks before it turns off, the status bar says pacing is off, low memory shows a note
 * whose one action turns pacing back on, and a space's priority is set from its menu and shows
 * in the header, the sidebar and Activity.
 */
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { DEFAULT_FEATURES } from '@strukt/shared/browser';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { App } from '../src/App';
import { useGovernor } from '../src/data/governor';
import { useWorkspace } from '../src/data/workspace';
import { useUi } from '../src/store';
import { HoldNotice, placeInLine } from '../src/travel/HoldNotice';
import { startTestEngine, type TestEngine } from './engine';

let engine: TestEngine;
const slow = { timeout: 8000 };

beforeEach(() => {
  localStorage.clear();
  useUi.setState({
    route: { view: 'settings' },
    settingsSection: 'memory',
    sidebar: { space: 'expanded', home: 'expanded' },
    peek: false,
    focus: false,
    switcherOpen: false,
    dialog: null,
    features: { ...DEFAULT_FEATURES },
  });
  useGovernor.setState({ usage: null, window: '1h', editorsAsleep: false });
  engine = startTestEngine();
});
afterEach(async () => {
  await engine.close();
});

async function open() {
  render(<App />);
  await waitFor(() => expect(useWorkspace.getState().source).toBe('engine'), slow);
  await waitFor(() => expect(useGovernor.getState().source).toBe('engine'), slow);
}

const tick = () =>
  act(async () => {
    engine.governor.sample(Date.now());
    engine.governor.govern(Date.now());
    await useGovernor.getState().refresh();
  });

describe('Pace work by memory', () => {
  it('shows the work slots under Memory › Pacing, also with Work off and pacing off', async () => {
    useUi.setState({ features: { ...DEFAULT_FEATURES, work: false } });
    engine.core.settings.set({ key: 'memory.pacing', value: false });
    await open();
    await screen.findByRole('switch', { name: 'Pace work by memory' }, slow);
    expect(await screen.findByText('Work slots', {}, slow)).toBeTruthy();
    const slots = screen.getByTestId('slots-control');
    expect(within(slots).getByRole('button', { name: 'Mode' }).textContent).toContain('Auto');
    expect(screen.getByText(/With pacing off, the slots alone set the pace/)).toBeTruthy();
    await userEvent.click(within(slots).getByRole('button', { name: 'Mode' }));
    await userEvent.click(await screen.findByRole('menuitemradio', { name: /Fixed/ }));
    await waitFor(() => expect(engine.core.settings.get()['queue.slots.mode']).toBe('fixed'));
    const fixed = await within(slots).findByRole('spinbutton', { name: 'Spaces at once' });
    await userEvent.clear(fixed);
    await userEvent.type(fixed, '5');
    await userEvent.tab();
    await waitFor(() => expect(engine.core.settings.get()['queue.slots.fixed']).toBe(5));
    expect(within(slots).queryByRole('spinbutton', { name: 'Most spaces at once' })).toBeNull();
  });

  it('asks before turning off, says so in the status bar, and turns back on at once', async () => {
    await open();
    const toggle = await screen.findByRole('switch', { name: 'Pace work by memory' }, slow);
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    expect(screen.getByText(/Off, it only watches, and work slots set the pace/)).toBeTruthy();

    // Off asks first, and Cancel changes nothing.
    await userEvent.click(toggle);
    let dialog = await screen.findByRole('dialog', { name: 'Stop pacing work by memory?' });
    expect(within(dialog).getByText(/Strukt keeps watching memory but stops acting on it/)).toBeTruthy();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(engine.core.settings.get()['memory.pacing']).toBe(true);

    await userEvent.click(screen.getByRole('switch', { name: 'Pace work by memory' }));
    dialog = await screen.findByRole('dialog', { name: 'Stop pacing work by memory?' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Stop pacing' }));
    await waitFor(() => expect(engine.core.settings.get()['memory.pacing']).toBe(false));
    await tick();
    const status = screen.getByRole('contentinfo', { name: 'Status' });
    await waitFor(() => expect(within(status).getByText(/^\d of 4 running, pacing off$/)).toBeTruthy(), slow);

    // On applies at once, with no question.
    await userEvent.click(screen.getByRole('switch', { name: 'Pace work by memory' }));
    await waitFor(() => expect(engine.core.settings.get()['memory.pacing']).toBe(true));
    expect(screen.queryByRole('dialog')).toBeNull();
    await tick();
    await waitFor(() => expect(within(status).getByText(/^\d of 4 running$/)).toBeTruthy(), slow);
    expect(document.body.textContent).not.toContain('undefined');
  });

  it('warns at low memory while pacing is off, and its one action turns pacing back on', async () => {
    engine.core.settings.set({ key: 'memory.pacing', value: false });
    useUi.setState({ route: { view: 'activity' } });
    engine.memory.free = 0.1;
    engine.memory.pressure = 4;
    await open();
    await tick();
    const note = await screen.findByRole('alert', {}, slow);
    expect(note.textContent).toContain("Memory is low. Strukt isn't pacing work, so things may slow down.");
    // Activity still shows the level, and that pacing is off.
    expect(screen.getAllByText(/critical, pacing off/).length).toBeGreaterThan(0);
    // It acted on nothing: no editors asleep, nothing paused.
    expect(useGovernor.getState().status).toMatchObject({ editorsAsleep: false, frozen: [] });
    expect(document.body.textContent).not.toContain('undefined');

    await userEvent.click(within(note).getByRole('button', { name: 'Turn pacing back on' }));
    await waitFor(() => expect(engine.core.settings.get()['memory.pacing']).toBe(true));
    await tick();
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull(), slow);
  });

  it('says a turn waits for a work slot, with its place in line', () => {
    expect([1, 2, 3, 4, 11, 12, 13, 21, 22].map(placeInLine)).toEqual([
      'next',
      '2nd',
      '3rd',
      '4th',
      '11th',
      '12th',
      '13th',
      '21st',
      '22nd',
    ]);
    render(<HoldNotice hold={{ reason: 'slot', place: 2, waiting: 3 }} agent="Claude" />);
    expect(screen.getByRole('status').textContent).toBe(
      'Waiting for a work slot, 2nd in line. It starts by itself when one is free. Send now starts it anyway.',
    );
  });
  it('says where Send now is on the Overview, which has no message box', () => {
    const { unmount } = render(
      <HoldNotice hold={{ reason: 'memory', level: 'critical' }} agent="Claude" overview />,
    );
    expect(screen.getByRole('status').textContent).toBe(
      "Memory on this Mac is critical. Strukt's next step waits here until it recovers. Send now in the AI view sends it anyway.",
    );
    unmount();
    render(<HoldNotice hold={{ reason: 'memory', level: 'critical' }} agent="Claude" />);
    expect(screen.getByRole('status').textContent).toContain('Send now sends it anyway.');
  });
});

describe('Priority spaces', () => {
  it('are marked from the space menu and show in the header, the sidebar and Activity', async () => {
    useUi.setState({ route: { space: engine.spaceId } });
    engine.core.spaces.setStatus(engine.spaceId, 'working');
    await open();
    await userEvent.click(await screen.findByRole('button', { name: 'More for this space' }, slow));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Mark as priority' }));
    await waitFor(() => expect(engine.core.spaces.get(engine.spaceId).priority).toBe(true));

    // The header's flag, which also removes it.
    expect(await screen.findByRole('button', { name: 'Priority, click to remove' })).toBeTruthy();
    // The sidebar's small marker.
    const sidebar = screen.getByRole('navigation', { name: 'Main' }).parentElement!;
    expect(within(sidebar).getAllByLabelText('Priority').length).toBeGreaterThan(0);
    expect(document.body.textContent).not.toContain('undefined');

    // Activity: the space's line in the live flow says so.
    await act(async () => useUi.getState().go({ view: 'activity' }));
    await waitFor(() => expect(screen.getAllByText(/priority, web/).length).toBeGreaterThan(0), slow);
    await act(async () => useUi.getState().go({ space: engine.spaceId }));

    await userEvent.click(await screen.findByRole('button', { name: 'Priority, click to remove' }));
    await waitFor(() => expect(engine.core.spaces.get(engine.spaceId).priority).toBe(false));
    await userEvent.click(await screen.findByRole('button', { name: 'More for this space' }));
    expect(await screen.findByRole('menuitem', { name: 'Mark as priority' })).toBeTruthy();
  });
});
