import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { App } from '../src/App';
import { useWorkspace } from '../src/data/workspace';
import { useProjectPage } from '../src/project/useProject';
import { useUi } from '../src/store';
import { startTestEngine, type TestEngine } from './engine';

let engine: TestEngine | undefined;
const slow = { timeout: 10_000 };

beforeEach(async () => {
  engine = await startTestEngine();
  act(() => {
    useUi.setState({
      route: { view: 'home' },
      closedProjects: [],
      homeTab: 'overview',
      sidebar: { space: 'expanded', home: 'expanded', project: 'expanded' },
      focus: false,
      dialog: null,
    });
    useProjectPage.setState({
      projectId: null,
      overview: null,
      error: null,
      period: 'month',
      preview: false,
    });
  });
  await act(() => useWorkspace.getState().load());
});
afterEach(async () => {
  await engine?.close();
  engine = undefined;
});

describe('project page', () => {
  it('opens from the sidebar with its usage, spaces and context', slow, async () => {
    // The project chat's own turn counts toward the project, as its setup.
    engine!.core.calls
      .start({
        kind: 'turn',
        service: 'claude',
        name: 'Project chat',
        purpose: 'setup:chat',
        projectId: engine!.projectId,
      })
      .end({
        outcome: 'ok',
        costUsd: 2.5,
        usage: { 'claude-opus-5-5': { input: 100, output: 20, cacheRead: 0, cacheWrite: 0 } },
      });
    render(<App />);
    // With one project, the sidebar's head is the project: it opens the page.
    await userEvent.click((await screen.findAllByRole('button', { name: /^web/ }))[0]!);
    expect(useUi.getState().route).toEqual({ project: engine!.projectId, tab: 'overview' });

    const page = await screen.findByRole('region', { name: 'web' });
    expect(within(page).getByRole('heading', { name: 'web' })).toBeTruthy();
    expect((await within(page).findAllByText('$2.50', {}, slow)).length).toBeGreaterThan(0);
    const usage = within(page).getByRole('region', { name: 'AI usage' });
    expect(within(usage).getByRole('img', { name: 'AI cost per day' })).toBeTruthy();
    expect(within(usage).getByText('Opus 5.5')).toBeTruthy();
    expect(within(usage).getByText('Project setup')).toBeTruthy();
    expect(within(page).getByRole('region', { name: 'Environments' }).textContent).toContain('Main');
    expect(within(page).getByRole('region', { name: 'Spaces' }).textContent).toContain('Yearly price');
    expect(within(page).getByText('No dashboards yet. New dashboard sets one up with AI.')).toBeTruthy();
    expect(page.textContent).not.toContain('undefined');

    // 7 days reads the engine again.
    await userEvent.click(within(usage).getByRole('radio', { name: '7 days' }));
    await waitFor(() => expect(useProjectPage.getState().overview?.usage.days).toHaveLength(7));

    // The header's way into the project's settings.
    await userEvent.click(within(page).getByRole('button', { name: 'Project settings' }));
    expect(useUi.getState()).toMatchObject({
      route: { view: 'settings' },
      settingsSection: 'projects',
      settingsProject: engine!.projectId,
    });
  });

  it('opens project settings on the tab each card edits', slow, async () => {
    const id = engine!.projectId;
    act(() => useUi.getState().go({ project: id, tab: 'overview' }));
    render(<App />);
    const page = await screen.findByRole('region', { name: 'web' });
    await within(page).findByRole('region', { name: 'Environments' }, slow);
    const edit = async (card: string, tab: string) => {
      act(() => useUi.getState().go({ project: id, tab: 'overview' }));
      const region = await screen.findByRole('region', { name: card });
      await userEvent.click(within(region).getByRole('button', { name: 'Edit' }));
      expect(useUi.getState().settingsProject, card).toBe(id);
      // The settings page takes the tab as it opens.
      expect(await screen.findByRole('tab', { name: tab, selected: true }, slow)).toBeTruthy();
    };
    await edit('Environments', 'Environments');
    await edit('Workflow', 'Workflow');
    await edit('Context', 'AI');
    act(() => useUi.getState().go({ project: id, tab: 'overview' }));
    await userEvent.click(await screen.findByRole('button', { name: /Saved in the repo/ }));
    expect(await screen.findByRole('tab', { name: 'Saved in the repo', selected: true }, slow)).toBeTruthy();
  });

  it("shows this month against the project's budget on its usage card", slow, async () => {
    engine!.core.calls
      .start({
        kind: 'turn',
        service: 'claude',
        name: 'Project chat',
        purpose: 'project',
        projectId: engine!.projectId,
      })
      .end({ outcome: 'ok', costUsd: 9, usage: {} });
    engine!.core.settings.set({
      key: 'ai.projectBudget',
      value: 10,
      scope: { scope: 'project', id: engine!.projectId },
    });
    render(<App />);
    await userEvent.click((await screen.findAllByRole('button', { name: /^web/ }))[0]!);
    const page = await screen.findByRole('region', { name: 'web' });
    const meter = await within(page).findByRole(
      'meter',
      { name: "This month against the project's budget" },
      slow,
    );
    expect(meter.getAttribute('aria-valuenow')).toBe('90');
    expect(within(page).getByText('$9.00 of $10.00 this month')).toBeTruthy();
  });

  it("chats in the project's own session, recorded as the project's usage", slow, async () => {
    act(() => useUi.setState({ route: { project: engine!.projectId, tab: 'chat' } }));
    render(<App />);
    expect(await screen.findByRole('heading', { name: 'Ask about web' })).toBeTruthy();
    const box = screen.getByRole('textbox', { name: "Message web's chat" });
    // The one composer: the provider, model and effort menu leads the bar, as in every chat.
    const picker = await screen.findByRole('button', { name: 'Provider, model and effort' }, slow);
    expect(box.parentElement!.querySelector('button')).toBe(picker);
    await userEvent.type(box, 'What changed this week?{Enter}');
    await waitFor(
      () =>
        expect(
          engine!.core.calls
            .list({ kinds: ['turn'] })
            .find((c) => c.purpose === 'setup:chat' && c.outcome !== 'running'),
        ).toMatchObject({ projectId: engine!.projectId, name: 'Project chat' }),
      slow,
    );
    expect(engine!.home.timeline().chapters).toEqual([]);
    expect(engine!.home.project(engine!.projectId).timeline().messages[0]).toMatchObject({
      kind: 'user',
      text: 'What changed this week?',
    });
    expect(document.body.textContent).not.toContain('undefined');
  });

  it('switches tabs and shows the empty Dashboards tab and the Connections tab', slow, async () => {
    act(() => useUi.setState({ route: { project: engine!.projectId, tab: 'dashboards' } }));
    render(<App />);
    expect(await screen.findByText('No dashboards yet')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Open Connections' }));
    expect(useUi.getState().route).toEqual({ project: engine!.projectId, tab: 'connections' });
    expect(await screen.findByText(/Servers here are for/)).toBeTruthy();
    expect(
      await screen.findByText('No servers for this project yet. Add one, or connect a recommendation below.'),
    ).toBeTruthy();
  });
});
