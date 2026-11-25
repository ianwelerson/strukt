import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { COMPLEXITY_HINT, DEFAULT_FEATURES } from '@strukt/shared/browser';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { App } from '../src/App';
import { useUi } from '../src/store';
import { startTestEngine, type TestEngine } from './engine';

const slow = { timeout: 4000 };
let engine: TestEngine | undefined;

beforeEach(() => {
  localStorage.clear();
  useUi.setState({
    route: { view: 'settings' },
    settingsSection: 'ai',
    settingsProject: null,
    dialog: null,
    features: { ...DEFAULT_FEATURES },
  });
});
afterEach(async () => {
  await engine?.close();
  engine = undefined;
});

const section = async (name: string) =>
  userEvent.click(
    within(screen.getByRole('navigation', { name: 'Settings sections' })).getByRole('button', { name }),
  );

describe('Settings frame', () => {
  it('keeps Close settings, the search and the sections with the rail too', async () => {
    useUi.setState({ sidebar: { space: 'rail' }, settingsBack: { view: 'work' } });
    render(<App />);
    const nav = screen.getByRole('navigation', { name: 'Settings sections' });
    expect(within(nav).getByRole('button', { name: 'Features' })).toBeTruthy();
    expect(screen.getAllByRole('searchbox', { name: 'Search settings' })).toHaveLength(1);
    // Esc leaves Settings for where you came from, the same as Close settings.
    await userEvent.keyboard('{Escape}');
    expect(useUi.getState().route).toEqual({ view: 'work' });
    act(() => useUi.getState().go({ view: 'settings' }));
    await userEvent.click(screen.getByRole('button', { name: /Close settings/ }));
    expect(useUi.getState().route).not.toEqual({ view: 'settings' });
  });
});

describe('Settings (D17.2)', () => {
  it('lists what automatic model choice starts each kind of work on, and hides it when off (ADR 0039)', async () => {
    engine = startTestEngine();
    render(<App />);
    const auto = await screen.findByRole('switch', { name: 'Choose the model for each kind of work' }, slow);
    expect(auto.getAttribute('aria-checked')).toBe('true');
    const routes = await screen.findByTestId('auto-routes', {}, slow);
    expect(routes.textContent).toContain('Spaces');
    expect(routes.textContent).not.toContain('undefined');
    // Effort for large items belongs to the manual setup.
    expect(screen.queryByLabelText('Effort for large items')).toBeNull();
    await userEvent.click(auto);
    await waitFor(() => expect(engine!.core.settings.get()['ai.autoModel']).toBe(false));
    await waitFor(() => expect(screen.queryByTestId('auto-routes')).toBeNull());
    expect(await screen.findByLabelText('Effort for large items')).toBeTruthy();
    expect(document.body.textContent).not.toContain('undefined');
  });

  it('says what each code complexity does, in the same words as setup', async () => {
    engine = startTestEngine();
    useUi.setState({ settingsSection: 'general' });
    render(<App />);
    const group = await screen.findByRole('radiogroup', { name: 'Code complexity' }, slow);
    expect(document.body.textContent).toContain(COMPLEXITY_HINT.standard);
    await userEvent.click(within(group).getByRole('radio', { name: 'Simple' }));
    await waitFor(() => expect(engine!.core.settings.get()['experience.complexity']).toBe('simple'));
    // All three show, and the picked one is marked.
    for (const hint of Object.values(COMPLEXITY_HINT)) expect(document.body.textContent).toContain(hint);
    const rowOf = (hint: string) => screen.getByText(hint).parentElement!;
    await waitFor(() => expect(rowOf(COMPLEXITY_HINT.simple).className).not.toBe(''));
    expect(rowOf(COMPLEXITY_HINT.standard).className).toBe('');
  });

  it('every section shows real settings that save as you change them', async () => {
    engine = startTestEngine();
    render(<App />);
    // AI: a toggle and a number from the catalog.
    await userEvent.click(await screen.findByRole('switch', { name: 'Outline before building' }, slow));
    await waitFor(() => expect(engine!.core.settings.get()['ai.planFirst']).toBe(true));
    const subAgents = screen.getByRole('spinbutton', { name: 'Sub-agents at once' });
    await userEvent.clear(subAgents);
    await userEvent.type(subAgents, '5');
    await userEvent.tab();
    await waitFor(() => expect(engine!.core.settings.get()['ai.subAgents']).toBe(5));
    // Cost: the monthly budget across all projects, and what happens when it is reached.
    const budget = screen.getByRole('spinbutton', { name: 'Monthly budget' });
    await userEvent.clear(budget);
    await userEvent.type(budget, '250');
    await userEvent.tab();
    await waitFor(() => expect(engine!.core.settings.get()['ai.monthlyBudget']).toBe(250));
    expect(screen.getByLabelText('When the budget is reached')).toBeTruthy();
    expect(screen.queryByLabelText('Monthly budget for this project')).toBeNull();
    // About the project is a project's own setting, not the app's.
    expect(screen.queryByLabelText('Project notes for the AI')).toBeNull();

    for (const [name, control] of [
      ['General', 'Clean up merged spaces after 7 days'],
      ['Work and queue', 'Check assigned items every'],
      ['Memory', 'Swap matters from'],
      ['Prompts', 'Every space'],
      ['Appearance', 'Density'],
      ['Advanced', 'Dev preview mode'],
    ] as const) {
      await section(name);
      expect(await screen.findByLabelText(control, {}, slow), name).toBeTruthy();
    }
    // Prompts save when you leave the field and reach the space's instructions.
    await section('Prompts');
    const prompt = await screen.findByLabelText('Pull requests');
    await userEvent.type(prompt, 'Link the design file.');
    await userEvent.tab();
    await waitFor(() => expect(engine!.core.settings.get()['prompts.pr']).toBe('Link the design file.'));
    // The connection check address lives in Travel, which needs its feature on.
    await act(async () => useUi.getState().setFeature('travel', true));
    await section('Travel');
    expect(await screen.findByLabelText('Address to check')).toBeTruthy();
  });

  it('Memory sets the warm editors and the smallest group worth pausing; Pull requests the local checks limits', async () => {
    engine = startTestEngine();
    render(<App />);
    await section('Memory');
    const warm = await screen.findByRole('spinbutton', { name: 'Warm editors' }, slow);
    await userEvent.clear(warm);
    await userEvent.type(warm, '4');
    await userEvent.tab();
    await waitFor(() => expect(engine!.core.settings.get()['memory.warmEditors']).toBe(4));
    const heavy = screen.getByRole('spinbutton', { name: 'Smallest process group worth pausing' });
    await userEvent.clear(heavy);
    await userEvent.type(heavy, '300');
    await userEvent.tab();
    await waitFor(() => expect(engine!.core.settings.get()['memory.heavyGroupMb']).toBe(300));
    await section('Pull requests');
    await userEvent.click(
      await screen.findByRole('button', { name: 'Increase Minutes before a check is stopped' }, slow),
    );
    await waitFor(() => expect(engine!.core.settings.get()['checks.timeoutMinutes']).toBe(31));
    await userEvent.click(
      screen.getByRole('button', { name: 'Decrease Minutes without output before a check is stopped' }),
    );
    await waitFor(() => expect(engine!.core.settings.get()['checks.quietMinutes']).toBe(4));
  });

  it('Advanced restarts the engine and links the strukt command, each after a confirm', async () => {
    engine = startTestEngine();
    render(<App />);
    await section('General');
    expect(await screen.findByRole('switch', { name: 'Send notifications' }, slow)).toBeTruthy();
    expect(screen.queryByText(/arrive with D17/)).toBeNull();

    await section('Advanced');
    // Nothing running: it restarts at once.
    await userEvent.click(await screen.findByRole('button', { name: 'Restart the engine' }, slow));
    await waitFor(() => expect(engine!.restarts()).toBe(1));
    expect(await screen.findByText('The engine restarted.')).toBeTruthy();

    await userEvent.click(screen.getByRole('button', { name: 'Link…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Link the strukt command?' });
    expect(within(dialog).getByText(/~\/\.local\/bin\/strukt/)).toBeTruthy();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Link strukt' }));
    expect(await screen.findByRole('button', { name: 'Unlink…' })).toBeTruthy();
    expect(engine.cliLink.state).toBe('linked');
  });

  it('Advanced says updates are off in test builds, and offers them in a signed one', async () => {
    engine = startTestEngine();
    render(<App />);
    await section('Advanced');
    expect(
      await screen.findByText(/^Updates: off\. Strukt 0\.4\.0 can't update itself\./, {}, slow),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Check now' })).toBeNull();
    cleanup();

    engine.updates.status = { state: 'idle', current: '0.4.0', checkedAt: null };
    render(<App />);
    await section('Advanced');
    await userEvent.click(await screen.findByRole('button', { name: 'Check now' }, slow));
    expect(await screen.findByText(/Strukt 0\.4\.0 is up to date/)).toBeTruthy();
    cleanup();

    engine.updates.status = { state: 'ready', current: '0.4.0', checkedAt: 1, next: '0.5.0' };
    render(<App />);
    await section('Advanced');
    expect(await screen.findByText(/Strukt 0\.5\.0 is ready/, {}, slow)).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Restart to update' }));
    await waitFor(() => expect(engine!.updates.installs).toBe(1));
    expect(screen.queryByText(/^Test build: Strukt checked this update/)).toBeNull();
  });

  it('Advanced offers an unsigned update with a notice, or its download when it cannot install', async () => {
    engine = startTestEngine();
    engine.updates.status = { state: 'ready', current: '0.4.0', checkedAt: 1, next: '0.5.0', unsigned: true };
    render(<App />);
    await section('Advanced');
    expect(await screen.findByText(/Strukt 0\.5\.0 is ready/, {}, slow)).toBeTruthy();
    expect(screen.getByText(/^Test build: Strukt checked this update against the checksum/)).toBeTruthy();
    cleanup();

    engine.updates.status = {
      state: 'manual',
      current: '0.4.0',
      checkedAt: 1,
      next: '0.5.0',
      unsigned: true,
      manual: { reason: 'disk-image' },
    };
    render(<App />);
    await section('Advanced');
    expect(
      await screen.findByText(
        'Strukt 0.5.0 is out. Strukt runs from the disk image. Move it to Applications first. Download it to update by hand.',
        {},
        slow,
      ),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Restart to update' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Download the update' }));
    await waitFor(() => expect(engine!.updates.downloads).toBe(1));
  });

  it("lists what runs without asking in a project's AI tab, and Remove makes it ask again", async () => {
    engine = startTestEngine();
    engine.core.alwaysAllow.add(engine.projectId, 'pnpm install');
    engine.core.alwaysAllow.add(engine.projectId, 'mcp__linear__create_issue');
    useUi.setState({ settingsSection: 'projects' });
    render(<App />);
    await userEvent.click(
      await within(screen.getByRole('main')).findByRole(
        'button',
        { name: new RegExp(engine.core.projects.summary(engine.projectId).name) },
        slow,
      ),
    );
    const tabs = await screen.findByRole('tablist', { name: 'Project settings' });
    await userEvent.click(within(tabs).getByRole('tab', { name: 'AI' }));
    const panel = screen.getByRole('tabpanel');
    expect(
      within(panel).getByRole('switch', { name: 'Add the AI as co-author of its commits' }),
    ).toBeTruthy();
    expect(await within(panel).findByText('pnpm install', {}, slow)).toBeTruthy();
    expect(within(panel).getByText('create_issue from linear')).toBeTruthy();
    expect(panel.textContent).not.toContain('undefined');
    await userEvent.click(within(panel).getByRole('button', { name: 'Remove pnpm install' }));
    await waitFor(() =>
      expect(engine!.core.alwaysAllow.list({ projectId: engine!.projectId })).toEqual([
        'mcp__linear__create_issue',
      ]),
    );
    await waitFor(() => expect(within(panel).queryByText('pnpm install')).toBeNull());
  });

  it("a project's tabs override the app, say where values come from and move them up", async () => {
    engine = startTestEngine();
    engine.core.settings.set({ key: 'prs.evidence', value: false });
    useUi.setState({ settingsSection: 'projects' });
    render(<App />);
    // In Settings › Projects, not the sidebar (whose head opens the project's page).
    await userEvent.click(
      await within(screen.getByRole('main')).findByRole(
        'button',
        { name: new RegExp(engine.core.projects.summary(engine.projectId).name) },
        slow,
      ),
    );
    const tabs = await screen.findByRole('tablist', { name: 'Project settings' });
    await userEvent.click(within(tabs).getByRole('tab', { name: 'Pull request and checks' }));
    const panel = screen.getByRole('tabpanel');
    // From the app until the project sets its own.
    expect(within(panel).getAllByText('from app').length).toBeGreaterThan(0);
    await userEvent.click(within(panel).getByRole('switch', { name: 'Evidence on every PR' }));
    await waitFor(() =>
      expect(engine!.core.settings.get({ projectId: engine!.projectId })['prs.evidence']).toBe(true),
    );
    expect(engine.core.settings.get()['prs.evidence']).toBe(false);
    expect(await within(panel).findByText('this project')).toBeTruthy();
    await userEvent.click(within(panel).getByRole('button', { name: 'Make it the app’s'.replace('’', "'") }));
    await waitFor(() => expect(engine!.core.settings.get()['prs.evidence']).toBe(true));

    // Each space: the project's commands.
    await userEvent.click(within(tabs).getByRole('tab', { name: 'Each space' }));
    const run = screen.getByRole('textbox', { name: 'Run command' });
    await userEvent.clear(run);
    await userEvent.type(run, 'pnpm dev');
    await userEvent.tab();
    await waitFor(() =>
      expect(engine!.core.projects.summary(engine!.projectId).commands.run).toBe('pnpm dev'),
    );

    // Editor: a project's own editor setting reaches its spaces' editors, not the app's.
    await userEvent.click(within(tabs).getByRole('tab', { name: 'Editor' }));
    expect(await screen.findByText(/uses the app's editor settings/)).toBeTruthy();
    await userEvent.type(screen.getByRole('textbox', { name: 'Editor setting' }), 'editor.tabSize');
    await userEvent.type(screen.getByRole('textbox', { name: 'Value' }), '4');
    await userEvent.click(screen.getByRole('button', { name: 'Set for this project' }));
    expect(await screen.findByText('editor.tabSize')).toBeTruthy();
    const merged = await window.strukt!.query<{ settings: string }>('editor.userData', {
      spaceId: engine.spaceId,
    });
    expect(JSON.parse(merged.settings)).toMatchObject({ 'editor.tabSize': 4 });
    expect(engine.userData.settings()).toEqual({});
  });
});
