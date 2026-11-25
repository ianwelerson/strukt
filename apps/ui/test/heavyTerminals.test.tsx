/**
 * Heavy terminals (ADR 0053), end to end through the real engine and governor over a fake process
 * table: a dev server left running in a space's terminal marks the space in the sidebar (its
 * tooltip says how much), the status bar's memory item hints at it, and the space's details say
 * what runs, with Open terminal and Stop terminals, which asks first.
 */
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { DEFAULT_FEATURES } from '@strukt/shared/browser';
import { MB } from '@strukt/governor';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { App } from '../src/App';
import { useGovernor } from '../src/data/governor';
import { shortCommand } from '../src/views/SpaceOverview';
import { useWorkspace } from '../src/data/workspace';
import { useUi } from '../src/store';
import { startTestEngine, type TestEngine } from './engine';

let engine: TestEngine;
const slow = { timeout: 8000 };
const GB = 1024 * MB;

beforeEach(() => {
  localStorage.clear();
  useUi.setState({
    route: { view: 'home' },
    sidebar: { space: 'expanded', home: 'expanded' },
    peek: false,
    focus: false,
    switcherOpen: false,
    dialog: null,
    features: { ...DEFAULT_FEATURES },
  });
  useGovernor.setState({ usage: null, window: '1h', editorsAsleep: false, terminalsStopped: {} });
  engine = startTestEngine({ mode: 'ai' });
});
afterEach(async () => {
  await engine.close();
});

/** A terminal in the test space running `next dev` (32 GB Mac: the line is 3.2 GB). */
function devServer(bytes: number) {
  const env = { STRUKT_SPACE_ID: engine.spaceId, STRUKT_PROCESS: 'terminal' };
  const shell = engine.procs.add({ ppid: 1, name: 'zsh', env, footprint: 5 * MB });
  return engine.procs.add({
    ppid: shell.pid,
    name: 'node',
    env,
    footprint: bytes,
    args: ['node', 'node_modules/.bin/next', 'dev'],
  });
}

const tick = (times = 1) =>
  act(async () => {
    for (let i = 0; i < times; i++) engine.governor.sample(Date.now() + i);
    await useGovernor.getState().refresh();
  });

async function open() {
  render(<App />);
  await waitFor(() => expect(useWorkspace.getState().source).toBe('engine'), slow);
  await waitFor(() => expect(useGovernor.getState().source).toBe('engine'), slow);
}

const sidebar = () => screen.getByRole('navigation', { name: 'Main' }).parentElement!;

describe('heavy terminals', () => {
  it('names a process as you would type it', () => {
    expect(shortCommand('node /Users/me/web/node_modules/.bin/vite --port 5173')).toBe('vite --port 5173');
    expect(shortCommand('/opt/homebrew/bin/python3 -m http.server')).toBe('http.server');
    expect(shortCommand('/usr/local/bin/docker compose up')).toBe('docker compose up');
    expect(shortCommand('node')).toBe('node');
    expect(shortCommand('')).toBe('');
  });

  it('marks the space in the sidebar and the status bar once its terminals pass the line', async () => {
    await open();
    const server = devServer(1 * GB);
    await tick(2);
    expect(within(sidebar()).queryByLabelText(/^Terminals use/)).toBeNull();

    server.footprint = 4 * GB;
    await tick(2);
    const mark = await within(sidebar()).findByLabelText('Terminals use 4.0 GB', {}, slow);
    const row = mark.closest('button')!;
    expect(row.getAttribute('aria-label')).toMatch(/^Yearly price, .+, Terminals use 4\.0 GB$/);
    // The row's tooltip says so.
    await userEvent.hover(row);
    await waitFor(
      () => expect(screen.getAllByRole('tooltip').some((t) => /Terminals use 4\.0 GB/.test(t.textContent!))),
      slow,
    );
    // The status bar's memory item hints at it.
    const status = screen.getByRole('contentinfo', { name: 'Status' });
    expect(within(status).getByLabelText('Heavy terminals')).toBeTruthy();
    expect(within(status).getByTitle(/Terminals in Yearly price use 4\.0 GB\./)).toBeTruthy();
    expect(document.body.textContent).not.toContain('undefined');

    // Off in Settings: no mark.
    engine.core.settings.set({ key: 'memory.terminalWarn', value: false });
    await tick();
    await waitFor(() => expect(within(sidebar()).queryByLabelText(/^Terminals use/)).toBeNull(), slow);
    expect(within(status).queryByLabelText('Heavy terminals')).toBeNull();
  });

  it("lists what runs in the space's Overview and stops the terminals only after you confirm", async () => {
    useUi.setState({ route: { space: engine.spaceId } });
    devServer(4 * GB);
    await tick(2);
    await open();
    act(() => useUi.getState().setOverview(engine.spaceId, true));
    const panel = await screen.findByRole('region', { name: 'Running here' }, slow);
    const note = await within(panel).findByRole('status', {}, slow);
    expect(within(note).getByText('Terminals use 4.0 GB')).toBeTruthy();
    // Tools by name: the full command is in the tooltip.
    expect(within(note).getByText('next dev').getAttribute('title')).toBe('node node_modules/.bin/next dev');
    expect(within(note).getByRole('button', { name: 'Open terminal' })).toBeTruthy();
    expect(note.textContent).not.toContain('undefined');

    // Stop asks first, and Cancel stops nothing.
    await userEvent.click(within(note).getByRole('button', { name: 'Stop terminals…' }));
    let dialog = await screen.findByRole('dialog', { name: "Stop this space's terminals?" });
    expect(dialog.textContent).toMatch(/Everything running in them ends/);
    expect(dialog.textContent).not.toContain('undefined');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(engine.terminalStops).toEqual([]);

    await userEvent.click(within(note).getByRole('button', { name: 'Stop terminals…' }));
    dialog = await screen.findByRole('dialog', { name: "Stop this space's terminals?" });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Stop terminals' }));
    await waitFor(() => expect(engine.terminalStops).toEqual([engine.spaceId]), slow);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull(), slow);
    // The mark goes at once, and the next sample agrees: the terminals are gone.
    await waitFor(() => expect(within(panel).queryByText('Terminals use 4.0 GB')).toBeNull(), slow);
    await tick();
    expect(useGovernor.getState().status.terminals).toEqual([]);
    expect(within(sidebar()).queryByLabelText(/^Terminals use/)).toBeNull();
  });

  it('has its settings under Memory › Terminals, the lines hidden while the mark is off', async () => {
    useUi.setState({ route: { view: 'settings' }, settingsSection: 'memory' });
    await open();
    const on = await screen.findByRole('switch', { name: 'Mark heavy terminals' }, slow);
    expect(on.getAttribute('aria-checked')).toBe('true');
    expect(screen.getByRole('spinbutton', { name: 'Heavy from' })).toBeTruthy();
    expect(screen.getByRole('spinbutton', { name: 'Heavy from when memory is tight' })).toBeTruthy();
    await userEvent.click(on);
    await waitFor(() => expect(engine.core.settings.get()['memory.terminalWarn']).toBe(false), slow);
    await waitFor(() => expect(screen.queryByRole('spinbutton', { name: 'Heavy from' })).toBeNull(), slow);
    expect(document.body.textContent).not.toContain('undefined');
  });
});
