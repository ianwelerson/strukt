/**
 * The editor setting in the window (ADR 0035): a space whose project has the editor off shows
 * in AI mode with a note and loads no editor frame, and Auto's suggestion to turn it off shows
 * on the project page and in the project's Editor settings, dismissible and never automatic.
 */
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/App';
import { useEditorPool } from '../src/editor/pool';
import { useWorkspace } from '../src/data/workspace';
import { useProjectPage } from '../src/project/useProject';
import { useUi } from '../src/store';
import { startTestEngine, type TestEngine } from './engine';

let engine: TestEngine | undefined;
const slow = { timeout: 10_000 };
const PYTHON_NOTE =
  'The editor has no tooling for Python in our tests. Turning it off saves memory, and the AI works on the code either way.';

beforeEach(async () => {
  engine = await startTestEngine();
  act(() => {
    useUi.setState({
      route: { view: 'home' },
      closedProjects: [],
      sidebar: { space: 'expanded', home: 'expanded', project: 'expanded' },
      focus: false,
      dialog: null,
      settingsProject: null,
      settingsProjectTab: null,
    });
    useProjectPage.setState({
      projectId: null,
      overview: null,
      error: null,
      period: 'month',
      preview: false,
    });
    useEditorPool.getState().reset();
  });
});
afterEach(async () => {
  await engine?.close();
  engine = undefined;
});

const off = () =>
  engine!.core.settings.set({
    key: 'editor.mode',
    value: 'off',
    scope: { scope: 'project', id: engine!.projectId },
  });

describe('a space with the editor off', () => {
  it('shows AI mode with a note, never loads an editor, and links to the setting', slow, async () => {
    off();
    const openEditor = vi.spyOn(window.strukt!, 'openEditor');
    await act(() => useWorkspace.getState().load());
    act(() => useUi.setState({ route: { space: engine!.spaceId } }));
    render(<App />);

    const view = await screen.findByRole('tablist', { name: 'Space view' });
    const editorTab = within(view).getByRole('tab', { name: 'Editor' });
    expect(editorTab.getAttribute('aria-disabled')).toBe('true');
    expect(within(view).getByRole('tab', { name: 'AI' }).getAttribute('aria-selected')).toBe('true');
    // The Editor tab can't be picked, and ⌃⌘A's switch keeps AI mode too.
    await userEvent.click(editorTab);
    await act(() => useWorkspace.getState().setMode(engine!.spaceId, 'editor'));
    expect(within(view).getByRole('tab', { name: 'AI' }).getAttribute('aria-selected')).toBe('true');

    const note = await screen.findByRole('note');
    expect(note.textContent).toContain('Editor off for this project');
    expect(screen.queryByRole('button', { name: 'Open editor' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Take over' })).toBeNull();
    // The terminal is the space's own, not the editor's (ADR 0064): it stays.
    expect(screen.getByRole('button', { name: 'Terminal' })).toBeTruthy();
    // No frame and no editor server for it: nothing asked the engine to open one.
    expect(document.querySelectorAll('iframe')).toHaveLength(0);
    expect(useEditorPool.getState().order).toEqual([]);
    expect(openEditor).not.toHaveBeenCalled();
    expect(document.body.textContent).not.toContain('undefined');

    await userEvent.click(within(note).getByRole('button', { name: 'Open settings' }));
    expect(useUi.getState()).toMatchObject({
      route: { view: 'settings' },
      settingsSection: 'projects',
      settingsProject: engine!.projectId,
    });
    const tab = await screen.findByRole('tabpanel', { name: 'Editor' }, slow);
    const row = await within(tab).findByRole('radiogroup', { name: 'Use the editor' }, slow);
    expect(within(row).getByRole('radio', { name: 'Off' }).getAttribute('aria-checked')).toBe('true');

    // On again from the same row: the space can switch to Editor.
    await userEvent.click(within(row).getByRole('radio', { name: 'On' }));
    await waitFor(() => expect(useWorkspace.getState().spaces[0]?.editorOff).toBeUndefined(), slow);
    expect(engine!.core.editorMode.off({ spaceId: engine!.spaceId })).toBe(false);
    expect(document.body.textContent).not.toContain('undefined');
  });
});

describe("a space's terminal", () => {
  it('opens from the header or ⌃⌘T without leaving the AI view (ADR 0064)', slow, async () => {
    await act(() => useWorkspace.getState().load());
    await act(() => useWorkspace.getState().setMode(engine!.spaceId, 'ai'));
    act(() => useUi.setState({ route: { space: engine!.spaceId }, terminalDock: {} }));
    render(<App />);
    const view = await screen.findByRole('tablist', { name: 'Space view' });
    const checked = (name: string) => within(view).getByRole('tab', { name }).getAttribute('aria-selected');
    expect(checked('AI')).toBe('true');
    await userEvent.click(screen.getByRole('button', { name: 'Terminal' }));
    await screen.findByRole('region', { name: 'Terminal' });
    expect(checked('AI')).toBe('true');
    expect(engine!.core.spaces.get(engine!.spaceId).mode).toBe('ai');
    await userEvent.keyboard('{Control>}{Meta>}t{/Meta}{/Control}');
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Terminal' })).toBeNull());
    expect(checked('AI')).toBe('true');
    expect(document.body.textContent).not.toContain('undefined');
  });
});

describe("Auto's suggestion to turn the editor off", () => {
  it('shows on the project page for a Python project and turns it off only when asked', slow, async () => {
    writeFileSync(join(engine!.folder, 'pyproject.toml'), '[project]\nname = "svc"\n');
    await act(() => useWorkspace.getState().load());
    act(() => useUi.setState({ route: { project: engine!.projectId, tab: 'overview' } }));
    render(<App />);

    const card = await screen.findByRole('region', { name: 'Editor' }, slow);
    expect(await within(card).findByText(PYTHON_NOTE, {}, slow)).toBeTruthy();
    expect(within(card).getByText('Python (no tooling)')).toBeTruthy();
    expect(within(card).getByText('Spaces have the editor.')).toBeTruthy();
    expect(within(card).getByRole('radio', { name: 'Auto' }).getAttribute('aria-checked')).toBe('true');
    // Only a suggestion: still on.
    expect(engine!.core.editorMode.off({ projectId: engine!.projectId })).toBe(false);
    expect(document.body.textContent).not.toContain('undefined');

    await userEvent.click(within(card).getByRole('button', { name: 'Turn the editor off' }));
    await waitFor(() => expect(engine!.core.editorMode.off({ projectId: engine!.projectId })).toBe(true));
    await waitFor(() => expect(useWorkspace.getState().spaces[0]?.editorOff).toBe(true));
    expect(await within(card).findByText('Spaces open in AI mode. No editor starts for them.')).toBeTruthy();
    expect(within(card).queryByText(PYTHON_NOTE)).toBeNull();
  });

  it("dismisses in the project's Editor settings and stays dismissed", slow, async () => {
    writeFileSync(join(engine!.folder, 'pyproject.toml'), '[project]\nname = "svc"\n');
    await act(() => useWorkspace.getState().load());
    act(() =>
      useUi.setState({
        route: { view: 'settings' },
        settingsSection: 'projects',
        settingsProject: engine!.projectId,
        settingsProjectTab: 'editor',
      }),
    );
    render(<App />);

    const tab = await screen.findByRole('tabpanel', { name: 'Editor' }, slow);
    expect(await within(tab).findByText(PYTHON_NOTE, {}, slow)).toBeTruthy();
    expect(within(tab).getByText('Languages: Python (no tooling)')).toBeTruthy();
    await userEvent.click(within(tab).getByRole('button', { name: 'Dismiss' }));
    await waitFor(() => expect(within(tab).queryByText(PYTHON_NOTE)).toBeNull());
    expect(engine!.core.editorMode.dismissed(engine!.projectId)).toBe(true);
    expect(engine!.core.editorMode.off({ projectId: engine!.projectId })).toBe(false);
    expect(document.body.textContent).not.toContain('undefined');
  });

  it('says nothing for a project whose languages have tooling', slow, async () => {
    writeFileSync(join(engine!.folder, 'package.json'), '{"devDependencies":{"typescript":"6.0.0"}}');
    writeFileSync(join(engine!.folder, 'pyproject.toml'), '[project]\nname = "svc"\n');
    await act(() => useWorkspace.getState().load());
    act(() => useUi.setState({ route: { project: engine!.projectId, tab: 'overview' } }));
    render(<App />);
    const card = await screen.findByRole('region', { name: 'Editor' }, slow);
    expect(await within(card).findByText(/TypeScript \(full tooling\)/, {}, slow)).toBeTruthy();
    expect(within(card).queryByRole('button', { name: 'Turn the editor off' })).toBeNull();
  });
});
