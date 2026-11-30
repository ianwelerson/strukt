import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MB, spaceWithTool } from '@strukt/governor';
import { DEFAULT_FEATURES } from '@strukt/shared/browser';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { App } from '../src/App';
import { useActivity } from '../src/data/activity';
import { useGovernor } from '../src/data/governor';
import { useWorkspace } from '../src/data/workspace';
import { useUi } from '../src/store';
import { startTestEngine, type TestEngine } from './engine';

let engine: TestEngine;
const slow = { timeout: 8000 };

beforeEach(() => {
  localStorage.clear();
  useUi.setState({
    route: { view: 'activity' },
    sidebar: { space: 'expanded', home: 'expanded' },
    peek: false,
    focus: false,
    switcherOpen: false,
    dialog: null,
    features: { ...DEFAULT_FEATURES },
  });
  useGovernor.setState({ usage: null, window: '1h', editorsAsleep: false });
  engine = startTestEngine();
  engine.core.spaces.setStatus(engine.spaceId, 'working');
});
afterEach(async () => {
  await engine.close();
});

async function open() {
  render(<App />);
  await waitFor(() => expect(useWorkspace.getState().source).toBe('engine'), slow);
  await waitFor(() => expect(useGovernor.getState().source).toBe('engine'), slow);
}

describe('Activity', () => {
  it('shows memory, slots, processes per space and what the governor did, from the engine', async () => {
    spaceWithTool(engine.procs, engine.spaceId, 'pnpm vitest run', 900 * MB);
    engine.memory.free = 0.4;
    engine.governor.sample(Date.now());
    await open();

    const status = screen.getByRole('contentinfo', { name: 'Status' });
    await waitFor(() => expect(within(status).getByText('40% free')).toBeTruthy(), slow);
    expect(within(status).getByText(/^\d of 4 running$/)).toBeTruthy();

    expect(screen.getByText('This Mac (32 GB)')).toBeTruthy();
    expect(screen.getAllByText('40% free').length).toBe(2);
    expect(screen.getByText('1 / 4')).toBeTruthy();

    const processes = screen.getByRole('region', { name: 'Processes' });
    await waitFor(() => expect(within(processes).getByText('pnpm vitest run')).toBeTruthy(), slow);
    expect(within(processes).getByText('Claude agent')).toBeTruthy();
    expect(within(processes).getByText('904 MB')).toBeTruthy();
    expect(within(processes).getByText('Strukt engine')).toBeTruthy();

    // Memory turns critical: the governor pauses the test run and says so.
    engine.memory.free = 0.1;
    act(() => {
      engine.governor.sample(Date.now());
      engine.governor.govern(Date.now());
    });
    await act(() => useGovernor.getState().refreshActivity());
    const events = screen.getByRole('region', { name: 'Events' });
    await waitFor(
      () => expect(within(events).getByText(/Paused pnpm vitest run \(904 MB\)/)).toBeTruthy(),
      slow,
    );
    expect(within(events).getByText('Critical (10% free)')).toBeTruthy();
    await waitFor(() => expect(within(processes).getByText('904 MB paused')).toBeTruthy(), slow);
    expect(useGovernor.getState().editorsAsleep).toBe(true);
    await waitFor(() => expect(within(status).getByText('10% free (critical)')).toBeTruthy(), slow);

    await userEvent.click(within(events).getByRole('radio', { name: 'Spaces' }));
    expect(within(events).queryByText(/Paused pnpm vitest run/)).toBeNull();
    expect(document.body.textContent).not.toContain('undefined');
  });

  it('changes how many spaces run at once from the Work slots card', async () => {
    await open();
    await userEvent.click(screen.getByRole('button', { name: /Work slots: change/ }));
    const pop = await screen.findByRole('group', { name: 'Run at once' });
    await userEvent.click(within(pop).getByRole('button', { name: 'Increase Most running spaces' }));
    await waitFor(() => expect(engine.core.settings.get()['queue.slots.ceiling']).toBe(5), slow);
    await userEvent.click(within(pop).getByRole('button', { name: 'Mode' }));
    await userEvent.click(await screen.findByRole('menuitemradio', { name: /Fixed/ }));
    await waitFor(() => expect(engine.core.settings.get()['queue.slots.mode']).toBe('fixed'), slow);
    await userEvent.click(within(pop).getByRole('switch', { name: 'Start queued work' }));
    await waitFor(() => expect(engine.core.settings.get()['queue.paused']).toBe(true), slow);
    const status = screen.getByRole('contentinfo', { name: 'Status' });
    await waitFor(
      () => expect(within(status).getByText(/^\d of 2 running, queue paused$/)).toBeTruthy(),
      slow,
    );
  });

  it("shows Home chat in Strukt's column with its calls", async () => {
    await open();
    const flow = screen.getByRole('region', { name: 'Live flow' });
    const home = within(flow).getByRole('link', { name: 'Home chat' });
    expect(within(home).getByText('idle')).toBeTruthy();
    const call = engine.core.calls.start({ kind: 'turn', service: 'claude', name: 'Home', purpose: 'home' });
    await waitFor(() => expect(within(home).getByText(/working/)).toBeTruthy(), slow);
    await userEvent.hover(home);
    const card = await screen.findByRole('tooltip');
    expect(within(card).getByText('Click to open Home')).toBeTruthy();
    call.end({ outcome: 'ok' });
  });

  it('shows a call in the Live flow within a second, with a card on hover', async () => {
    await open();
    const flow = screen.getByRole('region', { name: 'Live flow' });
    await waitFor(() => expect(within(flow).getByText('Claude API')).toBeTruthy(), slow);
    const started = Date.now();
    const call = engine.core.calls.start({
      kind: 'mcp',
      service: 'mcp:docs',
      name: 'search',
      spaceId: engine.spaceId,
    });
    await waitFor(() => expect(within(flow).getByText('docs')).toBeTruthy(), { timeout: 1000, interval: 20 });
    expect(Date.now() - started).toBeLessThan(1000);
    expect(within(flow).getByText(/1 call \/ 15m/)).toBeTruthy();
    await userEvent.hover(within(flow).getByText('docs'));
    const card = await screen.findByRole('tooltip');
    expect(within(card).getByText('Calls')).toBeTruthy();
    expect(within(card).getByText('Yearly price')).toBeTruthy();
    call.end({ outcome: 'error', error: 'no index' });
    await waitFor(() => expect(within(flow).getByText(/1 failed/)).toBeTruthy(), slow);
    await act(() => useActivity.getState().refreshFailed(0));
    const events = screen.getByRole('region', { name: 'Events' });
    expect(within(events).getByText('docs: search failed (no index)')).toBeTruthy();
    await userEvent.unhover(within(flow).getByText('docs'));
    await waitFor(() => expect(screen.queryByRole('tooltip')).toBeNull());
    await userEvent.hover(within(flow).getByText('Yearly price'));
    const spaceCard = await screen.findByRole('tooltip');
    expect(within(spaceCard).getByText('Click to open the space')).toBeTruthy();
    expect(document.body.textContent).not.toContain('undefined');
  });

  it('opens usage details from the Claude vital, by model, project and space', async () => {
    await engine.core.ai.runtime.send(engine.spaceId, { text: 'Show the yearly price' });
    await waitFor(() => expect(engine.core.ai.runtime.isRunning(engine.spaceId)).toBe(false), slow);
    engine.core.calls.rateLimit?.({
      service: 'claude',
      limit: 'tokens per minute',
      used: 0.38,
      source: 'API headers',
      at: Date.now(),
    });
    await open();
    const vital = screen.getByRole('button', { name: /AI today: open usage details/ });
    await waitFor(() => expect(within(vital).getByText(/rate limit 38%/)).toBeTruthy(), slow);
    await userEvent.click(vital);
    const dialog = await screen.findByRole('dialog', { name: 'Claude usage' });
    const byModel = within(dialog).getByRole('table', { name: 'By model' });
    await waitFor(() => expect(within(byModel).getByText('fake-large')).toBeTruthy(), slow);
    expect(within(dialog).getAllByText('Yearly price').length).toBeGreaterThan(0);
    expect(within(dialog).getByText('web')).toBeTruthy();
    await userEvent.click(within(dialog).getByRole('radio', { name: '7 days' }));
    expect(document.body.textContent).not.toContain('undefined');
    expect(document.body.textContent).not.toContain('NaN');
  });

  it('shows one today everywhere, with the plan, its windows and usage grouped by who did it', async () => {
    await engine.close();
    const resetsAt = Date.now() + 2 * 3600_000;
    engine = startTestEngine({
      fake: {
        plan: { limited: true, label: 'Your Claude plan, through the Claude CLI' },
        account: {
          signedIn: true,
          source: 'claude.ai',
          plan: 'max',
          models: [],
          windows: [
            { key: 'five_hour', limit: '5-hour limit', used: 0.42, resetsAt },
            { key: 'seven_day', limit: 'weekly limit', used: 0.18 },
          ],
        },
      },
    });
    const usage = { 'claude-opus-5-5': { input: 100, output: 20, cacheRead: 0, cacheWrite: 0 } };
    // Turns the old footer never saw: Home, and a project's dashboard builder.
    engine.core.calls
      .start({ kind: 'turn', service: 'claude', name: 'Home', purpose: 'home' })
      .end({ outcome: 'ok', costUsd: 1.25, usage });
    engine.core.calls
      .start({
        kind: 'turn',
        service: 'claude',
        name: 'Dashboard builder',
        purpose: 'setup:dashboard',
        projectId: engine.projectId,
      })
      .end({ outcome: 'ok', costUsd: 2, usage });
    engine.core.calls
      .start({ kind: 'model', service: 'claude', name: 'chapter name', purpose: 'strukt' })
      .end({ outcome: 'ok', costUsd: 0.5, usage });
    await open();
    const status = screen.getByRole('contentinfo', { name: 'Status' });
    await waitFor(() => expect(status.textContent).toContain('AI today≈ $3.75, 5-hour 42%'), slow);
    const vital = screen.getByRole('button', { name: /AI today: open usage details/ });
    expect(within(vital).getByText('≈ $3.75')).toBeTruthy();
    expect(vital.textContent).toContain('Max plan, at API prices');
    expect(vital.textContent).toContain('Weekly 18%');

    await userEvent.click(vital);
    const dialog = await screen.findByRole('dialog', { name: 'Claude usage' });
    await waitFor(() => expect(within(dialog).getByText('Max plan limits')).toBeTruthy(), slow);
    expect(within(dialog).getByText('5-hour limit')).toBeTruthy();
    expect(within(dialog).getByText('Weekly limit')).toBeTruthy();
    expect(within(dialog).getByRole('meter', { name: '5-hour limit used' })).toBeTruthy();
    expect(dialog.textContent).toContain('isn’t billed per call');
    const home = within(dialog).getByRole('region', { name: 'Home' });
    expect(within(home).getByText('Home chat')).toBeTruthy();
    const web = within(dialog).getByRole('region', { name: 'web' });
    expect(within(web).getByText('Setup')).toBeTruthy();
    expect(within(web).getByText('Dashboard builder')).toBeTruthy();
    const own = within(dialog).getByRole('region', { name: 'Strukt itself' });
    expect(within(own).getByText('Chapter titles')).toBeTruthy();
    expect(within(dialog).getByRole('img', { name: 'You started $3.25, Ran on its own $0.50' })).toBeTruthy();
    expect(document.body.textContent).not.toContain('undefined');
    expect(document.body.textContent).not.toContain('NaN');
  });

  it('shows the monthly budget tile, or how to set one', async () => {
    await open();
    await userEvent.click(screen.getByRole('button', { name: /AI today: open usage details/ }));
    let dialog = await screen.findByRole('dialog', { name: 'Claude usage' });
    await waitFor(() => expect(within(dialog).getByText('Set one in Settings › AI')).toBeTruthy(), slow);
    await userEvent.click(within(dialog).getByText('Set one in Settings › AI'));
    expect(useUi.getState().route).toEqual({ view: 'settings' });
    expect(useUi.getState().settingsSection).toBe('ai');

    engine.core.settings.set({ key: 'ai.monthlyBudget', value: 1500 });
    act(() => useUi.getState().go({ view: 'activity' }));
    await userEvent.click(await screen.findByRole('button', { name: /AI today: open usage details/ }));
    dialog = await screen.findByRole('dialog', { name: 'Claude usage' });
    await waitFor(() => expect(within(dialog).getByText('of $1,500')).toBeTruthy(), slow);
    expect(within(dialog).getByRole('meter', { name: 'This month against the monthly budget' })).toBeTruthy();
  });

  it('hides estimated cost on tiles and the status bar when Show estimated cost is off', async () => {
    engine.core.settings.set({ key: 'ai.showCost', value: false });
    await open();
    const vital = screen.getByRole('button', { name: /AI today: open usage details/ });
    await waitFor(() => expect(within(vital).getByText(/tokens/)).toBeTruthy(), slow);
    expect(within(vital).queryByText(/\$/)).toBeNull();
    const status = screen.getByRole('contentinfo', { name: 'Status' });
    expect(status.textContent).not.toMatch(/Claude \$/);
  });

  it('shows the time sheet with the Time sheet feature on, and copies it', async () => {
    const user = userEvent.setup();
    engine.core.settings.set({ key: 'features.time', value: true });
    useUi.setState({ features: { ...DEFAULT_FEATURES, time: true } });
    // Midday, so the 90 recorded minutes are all in today's past whatever the real clock says.
    // Only Date is faked; timers stay real for the screen.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date().setHours(12, 0, 0, 0));
    onTestFinished(() => void vi.useRealTimers());
    const start = new Date().setHours(10, 0, 0, 0);
    for (let i = 0; i < 90; i++)
      engine.core.time.beat({ idleMs: 0, focused: true, spaceId: engine.spaceId }, start + i * 60_000);
    await open();
    await user.click(screen.getByRole('button', { name: 'Your time today' }));
    const day = await screen.findByRole('region', { name: 'Your day' });
    await waitFor(() => expect(within(day).getByText('Yearly price')).toBeTruthy(), slow);
    const row = within(day).getByText('Working day').closest('tr')!;
    // The app's own beat for this minute may add one.
    expect(row.textContent).toMatch(/^Working day1h 3[01]m—$/);
    await user.click(within(day).getByRole('button', { name: 'Copy the time sheet' }));
    expect(await navigator.clipboard.readText()).toMatch(/1h 30m\s+Yearly price/);
    expect(screen.getByRole('region', { name: 'Time by project' })).toBeTruthy();
    expect(document.body.textContent).not.toContain('undefined');
  });

  it('shows the latest events and lists every one, with search, in View all', async () => {
    for (let i = 0; i < 12; i++)
      engine.core.events.append({
        type: 'space.status_changed',
        subjectType: 'space',
        subjectId: engine.spaceId,
        data: { to: i === 0 ? 'blocked' : 'paused' },
      });
    await open();
    await act(() => useGovernor.getState().refreshActivity());
    const events = screen.getByRole('region', { name: 'Events' });
    await waitFor(() => expect(within(events).getAllByText('Paused').length).toBe(7), slow);
    await userEvent.click(within(events).getByRole('button', { name: /^View all \d+ events$/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Events' });
    expect(within(dialog).getAllByText('Paused').length).toBe(11);
    await userEvent.type(within(dialog).getByRole('searchbox', { name: 'Search events' }), 'setup');
    expect(within(dialog).queryByText('Paused')).toBeNull();
    expect(within(dialog).getByText('Setup failed')).toBeTruthy();
    expect(within(dialog).getByRole('radio', { name: 'Memory' })).toBeTruthy();
  });

  it('hides Time while the Time sheet feature is off', async () => {
    await open();
    expect(screen.queryByRole('tab', { name: 'Time' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Your time today' })).toBeNull();
  });

  it('shows disk use per space and archives unused ones after you confirm', async () => {
    engine.core.spaces.setStatus(engine.spaceId, 'paused');
    engine.core.database.sqlite
      .prepare('update spaces set updated_at = ? where id = ?')
      .run(Date.now() - 8 * 864e5, engine.spaceId);
    await engine.core.disk.measure();
    await open();
    await userEvent.click(screen.getByRole('tab', { name: 'Disk' }));
    const disk = await screen.findByRole('region', { name: 'Disk' });
    await waitFor(() => expect(within(disk).getByText(/Yearly price/)).toBeTruthy(), slow);
    expect(within(disk).getByText('unused')).toBeTruthy();
    await userEvent.click(within(disk).getByRole('button', { name: /Archive unused folders \(1\)/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Archive 1 unused space?' });
    expect(engine.core.spaces.get(engine.spaceId).status).toBe('paused');
    // Archiving needs a git repo; the workspace's own archive call is what Disk drives.
    const archived: string[] = [];
    useWorkspace.setState({ archiveSpace: async (id: string) => void archived.push(id) });
    await userEvent.click(within(dialog).getByRole('button', { name: /Archive and free/ }));
    await waitFor(() => expect(archived).toEqual([engine.spaceId]), slow);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull(), slow);
  });

  it('lists setup and check runs, and the log', async () => {
    const ev = (type: string, data: Record<string, string | boolean>) =>
      engine.core.events.append({ type, subjectType: 'space', subjectId: engine.spaceId, data });
    ev('space.status_changed', { from: 'new', to: 'setting_up' });
    ev('space.setup_step', { step: 'setup', detail: 'pnpm install' });
    ev('space.ready', {});
    await open();
    await userEvent.click(screen.getByRole('tab', { name: 'Runs' }));
    const runs = await screen.findByRole('region', { name: 'Runs' });
    await waitFor(() => expect(within(runs).getByText('Set up a new space')).toBeTruthy(), slow);
    expect(within(runs).getByText('passed')).toBeTruthy();
    await userEvent.click(within(runs).getByText('Set up a new space'));
    expect(within(runs).getByText(/Ran the setup command: pnpm install/)).toBeTruthy();
    await userEvent.click(screen.getByRole('tab', { name: 'Logs' }));
    const logs = await screen.findByRole('region', { name: 'Logs' });
    await waitFor(() => expect(within(logs).getByText('Nothing matches.')).toBeTruthy(), slow);
    expect(document.body.textContent).not.toContain('undefined');
  });
});
