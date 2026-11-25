/**
 * The workflow screens (R3-6): a project's Workflow tab explains what a workflow is, shows the
 * one in use, customizes it from the app's and resets it after a confirm. The editor is
 * structured, checks every change and blocks Save while anything is wrong. The app's workflow in
 * Settings › Pull requests uses the same editor.
 */
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { DEFAULT_FEATURES } from '@strukt/shared/browser';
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
    settingsSection: 'projects',
    settingsProject: null,
    dialog: null,
    features: { ...DEFAULT_FEATURES },
  });
});
afterEach(async () => {
  cleanup();
  await engine?.close();
  engine = undefined;
});

async function openWorkflowTab(e: TestEngine) {
  render(<App />);
  // The first screen of a run waits for the engine to start.
  await screen.findByRole('navigation', { name: 'Settings sections' }, { timeout: 10_000 });
  await userEvent.click(
    await within(screen.getByRole('main')).findByRole(
      'button',
      { name: new RegExp(e.core.projects.summary(e.projectId).name) },
      slow,
    ),
  );
  const tabs = await screen.findByRole('tablist', { name: 'Project settings' });
  await userEvent.click(within(tabs).getByRole('tab', { name: 'Workflow' }));
  return screen.getByRole('tabpanel');
}

describe('workflows', () => {
  it("customizes the project's workflow from the app's, checks it and resets it", async () => {
    engine = startTestEngine();
    engine.core.settings.set({ key: 'workflow.default', value: 'ship-draft-pr' });
    const panel = await openWorkflowTab(engine);

    // What a workflow is, and the one this project follows: the app's.
    expect(await within(panel).findByText(/A workflow is the list of steps/, {}, slow)).toBeTruthy();
    const card = within(panel).getByLabelText('Workflow: Ship as draft PR');
    expect(within(card).getByText("The app's workflow")).toBeTruthy();
    const steps = within(card).getByRole('list', { name: 'Steps of Ship as draft PR' });
    expect(within(steps).getAllByRole('listitem')).toHaveLength(6);
    expect(within(steps).getByText('When the space starts')).toBeTruthy();
    expect(within(steps).getByText('After Build')).toBeTruthy();
    expect(panel.textContent).not.toContain('undefined');

    // Customize starts from a copy of the app's workflow.
    await userEvent.click(within(panel).getByRole('button', { name: 'Customize for this project' }));
    const editor = await screen.findByRole('region', { name: 'Customize for web' });
    expect(within(editor).getByRole('textbox', { name: 'Name' })).toHaveProperty('value', 'Ship as draft PR');
    const save = within(editor).getByRole('button', { name: 'Save and use for this project' });

    // A problem shows next to its field and blocks Save.
    const name = within(editor).getByRole('textbox', { name: 'Name' });
    await userEvent.clear(name);
    expect(within(editor).getByText('Give the workflow a name.')).toBeTruthy();
    expect(within(editor).getByText('Fix 1 problem to save.')).toBeTruthy();
    expect(save).toHaveProperty('disabled', true);
    await userEvent.type(name, 'Shop flow');
    expect(save).toHaveProperty('disabled', false);

    // Remove Confirm, move Inspect before Build, add instructions and a requirement.
    await userEvent.click(within(editor).getByRole('button', { name: 'Remove Confirm' }));
    await userEvent.click(within(editor).getByRole('button', { name: 'Move Inspect up' }));
    await userEvent.click(within(editor).getByRole('button', { name: 'Add instructions for Build' }));
    await userEvent.type(
      within(editor).getByRole('textbox', { name: 'Instructions for Build' }),
      'Keep the API stable.',
    );
    const implementRequirements = within(editor).getByRole('group', { name: 'Requirements of Build' });
    await userEvent.click(within(implementRequirements).getByRole('button', { name: 'Local checks' }));

    // The preview follows the edits; View as file shows what is saved.
    const preview = within(editor).getByRole('list', { name: 'Preview' });
    expect(
      within(preview)
        .getAllByRole('listitem')
        .map((li) => li.querySelector('b')?.textContent),
    ).toEqual(['Scope', 'Inspect', 'Build', 'Open PR', 'Wrap up']);
    await userEvent.click(within(editor).getByRole('radio', { name: 'View as file' }));
    const file = within(editor).getByLabelText('The workflow as a file');
    expect(file.textContent).toContain('name: Shop flow');
    expect(file.textContent).toContain('instructions: Keep the API stable.');
    expect(editor.textContent).not.toContain('undefined');

    await userEvent.click(save);
    await waitFor(() => {
      const id = engine!.core.settings.get({ projectId: engine!.projectId })['workflow.default'];
      const w = engine!.core.workflows.get({ workflowId: id, projectId: engine!.projectId });
      expect(w).toMatchObject({ name: 'Shop flow', projectId: engine!.projectId });
      expect(w.phases.map((p) => p.name)).toEqual(['Scope', 'Inspect', 'Build', 'Open PR', 'Wrap up']);
      expect(w.phases[2]).toMatchObject({
        instructions: 'Keep the API stable.',
        requirements: ['local_checks'],
      });
    });
    // The app's stays as it was.
    expect(engine.core.settings.get()['workflow.default']).toBe('ship-draft-pr');

    const custom = await within(panel).findByLabelText('Workflow: Shop flow', {}, slow);
    expect(within(custom).getByText('Custom for this project')).toBeTruthy();

    // Reset asks first, then the project follows the app's again.
    await userEvent.click(within(custom).getByRole('button', { name: "Reset to the app's" }));
    const confirm = await screen.findByRole('dialog', { name: "Reset to the app's workflow?" });
    await userEvent.click(within(confirm).getByRole('button', { name: 'Reset' }));
    await waitFor(() =>
      expect(
        engine!.core.workflows.list({ projectId: engine!.projectId }).some((w) => w.name === 'Shop flow'),
      ).toBe(false),
    );
    expect(engine.core.settings.get({ projectId: engine.projectId })['workflow.default']).toBe(
      'ship-draft-pr',
    );
    expect(await within(panel).findByLabelText('Workflow: Ship as draft PR', {}, slow)).toBeTruthy();
  });

  it('adds steps of each type and names your own', async () => {
    engine = startTestEngine();
    const panel = await openWorkflowTab(engine);
    const card = await within(panel).findByLabelText('Workflow: Free-form', {}, slow);
    // Free-form says it has no phases once, in its description.
    expect(within(card).getByText(/No phases/)).toBeTruthy();
    expect(within(card).queryByText(/No steps/)).toBeNull();
    await userEvent.click(within(panel).getByRole('button', { name: 'Customize for this project' }));
    const editor = await screen.findByRole('region', { name: 'Customize for web' });
    await userEvent.click(within(editor).getByRole('button', { name: 'Add step' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Inspect' }));
    // A built-in step starts with its usual requirements.
    expect(
      within(within(editor).getByRole('group', { name: 'Requirements of Inspect' })).getByRole('button', {
        name: 'Code review',
      }),
    ).toHaveProperty('ariaPressed', 'true');
    await userEvent.click(within(editor).getByRole('button', { name: 'Add step' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Your own step' }));
    const stepName = within(editor).getByRole('textbox', { name: 'Name of step 2' });
    await userEvent.clear(stepName);
    expect(within(editor).getByText('Give this step a name.')).toBeTruthy();
    await userEvent.type(stepName, 'Write docs');
    await userEvent.click(within(editor).getByRole('button', { name: 'Save and use for this project' }));
    await waitFor(() => {
      const id = engine!.core.settings.get({ projectId: engine!.projectId })['workflow.default'];
      const w = engine!.core.workflows.get({ workflowId: id, projectId: engine!.projectId });
      expect(w.phases.map((p) => [p.name, p.kind])).toEqual([
        ['Inspect', 'inspect'],
        ['Write docs', 'custom'],
      ]);
    });
  });

  it("customizes the app's workflow in Settings › Pull requests", async () => {
    engine = startTestEngine();
    useUi.setState({ settingsSection: 'prs' });
    render(<App />);
    const card = await screen.findByLabelText('Workflow: Free-form', {}, slow);
    expect(within(card).getByText('Built in')).toBeTruthy();
    await userEvent.click(within(card).getByRole('button', { name: 'Customize' }));
    const editor = await screen.findByRole('region', { name: 'Customize Free-form' });
    await userEvent.click(within(editor).getByRole('button', { name: 'Add step' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Scope' }));
    await userEvent.click(within(editor).getByRole('button', { name: "Save and make it the app's" }));
    await waitFor(() => {
      const id = engine!.core.settings.get()['workflow.default'];
      expect(id).not.toBe('free-form');
      expect(engine!.core.workflows.get({ workflowId: id }).phases.map((p) => p.name)).toEqual(['Scope']);
    });
    const own = await screen.findByLabelText('Workflow: Free-form', {}, slow);
    expect(within(own).getByText('Your own')).toBeTruthy();
    expect(document.body.textContent).not.toContain('undefined');
  });

  describe('a workflow removed from the repo', () => {
    const TEAM =
      'name: Team\nphases:\n  - name: Build\n    instructions: Keep the API.\n  - name: Inspect\n    requirements: [review]\n';
    /** The card the engine raises when a pull deletes a project workflow's file. */
    const removedCard = (e: TestEngine, wasDefault: boolean) =>
      e.core.inbox.add({
        kind: 'confirm',
        spaceId: null,
        title: "Team was removed from web's repo",
        body: "New spaces now use the app's workflow.",
        options: [{ label: 'Make a new workflow from it' }, { label: 'Dismiss' }],
        subject: {
          kind: 'workflow_removed',
          projectId: e.projectId,
          workflowId: 'wf_gone',
          name: 'Team',
          file: '.strukt/workflows/wf_gone.yaml',
          wasDefault,
          yaml: TEAM,
        },
      });

    it('offers a new workflow from it, prefilled, on the Workflow tab', async () => {
      engine = startTestEngine();
      const card = removedCard(engine, true);
      const panel = await openWorkflowTab(engine);
      const offer = await within(panel).findByRole(
        'region',
        { name: 'Team was removed from the repo' },
        slow,
      );
      expect(offer.textContent).toContain('.strukt/workflows/wf_gone.yaml');
      expect(offer.textContent).toContain("New spaces now use the app's workflow.");
      expect(panel.textContent).not.toContain('undefined');

      await userEvent.click(within(offer).getByRole('button', { name: 'Make a new workflow from it' }));
      const editor = await screen.findByRole('region', { name: 'New workflow from Team' });
      expect(within(editor).getByRole('textbox', { name: 'Name' })).toHaveProperty('value', 'Team');
      expect(within(editor).getByRole('textbox', { name: 'Instructions for Build' })).toHaveProperty(
        'value',
        'Keep the API.',
      );
      expect(document.body.textContent).not.toContain('undefined');
      await userEvent.click(within(editor).getByRole('button', { name: 'Save and use for this project' }));

      // A new workflow with a new id, picked for the project, and the card is closed.
      const own = await screen.findByLabelText('Workflow: Team', {}, slow);
      expect(within(own).getByText('Custom for this project')).toBeTruthy();
      const made = engine.core.workflows.list({ projectId: engine.projectId }).find((w) => w.name === 'Team');
      expect(made?.id).toMatch(/^wf_/);
      expect(made?.id).not.toBe('wf_gone');
      expect(engine.core.inbox.get(card.id).state).toBe('answered');
      expect(screen.queryByRole('region', { name: 'Team was removed from the repo' })).toBeNull();
    });

    it("offers the app's workflow when the project still names the removed one", async () => {
      engine = startTestEngine();
      engine.core.settings.set({ key: 'workflow.default', value: 'ship-draft-pr' });
      engine.core.settings.set({
        key: 'workflow.default',
        value: 'wf_gone',
        scope: { scope: 'project', id: engine.projectId },
      });
      const card = removedCard(engine, true);
      const panel = await openWorkflowTab(engine);
      const offer = await within(panel).findByRole(
        'region',
        { name: 'Team was removed from the repo' },
        slow,
      );
      expect(offer.textContent).toContain("This project's settings still name it.");
      const current = within(panel).getByLabelText('Workflow: Ship as draft PR');
      expect(current.textContent).toContain('This project still names a removed workflow.');
      expect(panel.textContent).not.toContain('undefined');

      await userEvent.click(within(offer).getByRole('button', { name: "Use the app's" }));
      await waitFor(() =>
        expect(
          engine!.core.settings
            .explain({ projectId: engine!.projectId })
            .find((r) => r.key === 'workflow.default')?.source,
        ).not.toBe('project'),
      );
      await waitFor(() =>
        expect(within(panel).queryByText("This project's settings still name it.")).toBeNull(),
      );
      expect(within(panel).queryByText('This project still names a removed workflow.')).toBeNull();
      // The card stays: a new workflow from it can still be made.
      expect(engine.core.inbox.get(card.id).state).toBe('open');
    });

    it('dismisses it for good', async () => {
      engine = startTestEngine();
      const card = removedCard(engine, false);
      const panel = await openWorkflowTab(engine);
      const offer = await within(panel).findByRole(
        'region',
        { name: 'Team was removed from the repo' },
        slow,
      );
      expect(offer.textContent).not.toContain("New spaces now use the app's workflow.");
      await userEvent.click(within(offer).getByRole('button', { name: 'Dismiss' }));
      await waitFor(() =>
        expect(screen.queryByRole('region', { name: 'Team was removed from the repo' })).toBeNull(),
      );
      expect(engine.core.inbox.get(card.id).state).toBe('dismissed');
    });

    it('opens the editor from Home’s Needs you', async () => {
      engine = startTestEngine();
      removedCard(engine, false);
      useUi.setState({ route: { view: 'home' }, homeTab: 'overview' });
      render(<App />);
      const needs = await screen.findByRole('region', { name: 'Needs you' }, { timeout: 10_000 });
      expect(await within(needs).findByText("Team was removed from web's repo", {}, slow)).toBeTruthy();
      expect(needs.textContent).toContain('Workflow');
      expect(needs.textContent).not.toContain('undefined');
      await userEvent.click(within(needs).getByRole('button', { name: 'Make a new workflow from it' }));
      const editor = await screen.findByRole('region', { name: 'New workflow from Team' }, slow);
      expect(within(editor).getByRole('button', { name: 'Save workflow' })).toBeTruthy();
    });
  });
});
