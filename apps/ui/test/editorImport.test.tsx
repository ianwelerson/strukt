import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { DEFAULT_FEATURES } from '@strukt/shared/browser';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { App } from '../src/App';
import { shareSnippet, shareUserFile } from '../src/editor/EditorFrames';
import { lastImportText } from '../src/settings/EditorImport';
import { useUi } from '../src/store';
import { startTestEngine, type TestEngine } from './engine';

// The fixture VS Code setup the editor package's tests read too.
const fixture = join(import.meta.dirname, '../../../packages/editor/test/fixtures/vscode');
const vscode = { userDir: join(fixture, 'User'), extensionsDir: join(fixture, 'extensions') };
const slow = { timeout: 4000 };
let engine: TestEngine | undefined;

beforeEach(() => {
  localStorage.clear();
  useUi.setState({
    route: { view: 'settings' },
    settingsSection: 'editor',
    dialog: null,
    features: { ...DEFAULT_FEATURES },
  });
});
afterEach(async () => {
  await engine?.close();
  engine = undefined;
});

describe('Import from VS Code', () => {
  it('previews what comes over, then imports it for every space', async () => {
    engine = startTestEngine({ vscode, openVsx: ['dbaeumer.vscode-eslint', 'esbenp.prettier-vscode'] });
    render(<App />);
    expect(await screen.findByText(/Bring your settings, keybindings, snippets/, {}, slow)).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Import…' }));

    const dialog = await screen.findByRole('dialog', { name: 'Import from VS Code' });
    // The preview, before anything changes.
    expect(await within(dialog).findByText('5 settings', {}, slow)).toBeTruthy();
    expect(
      within(dialog).getByText(/Left out because they look like secrets: someTool\.apiKey/),
    ).toBeTruthy();
    expect(within(dialog).queryByText(/fake-password/)).toBeNull();
    expect(within(dialog).getByText('2 keybindings')).toBeTruthy();
    expect(within(dialog).getByText('typescript.json')).toBeTruthy();
    expect(within(dialog).getByText('2 of 3 found on Open VSX.')).toBeTruthy();
    const list = within(dialog).getByRole('list', { name: 'Extensions' });
    expect(within(list).getByText('Not on Open VSX')).toBeTruthy();
    expect(engine.userData.read().settings).toBe('{}\n');

    // Leave Prettier out.
    await userEvent.click(within(dialog).getByRole('checkbox', { name: 'Import esbenp.prettier-vscode' }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Import and install 1 extension' }));

    expect(await within(dialog).findByText('1 extension installed', {}, slow)).toBeTruthy();
    expect(engine.installs).toEqual([['dbaeumer.vscode-eslint']]);
    expect(engine.userData.read().settings).toContain('JetBrainsMonoNL Nerd Font');
    expect(engine.userData.read().settings).not.toContain('fake');
    expect(Object.keys(engine.userData.read().snippets)).toEqual(['typescript.json']);

    await userEvent.click(within(dialog).getByRole('button', { name: 'Done' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(
      await screen.findByText(
        'Settings, keybindings, snippets and 3 extensions. 1 of 3 found on Open VSX.',
        {},
        slow,
      ),
    ).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Import again' })).toBeTruthy();
  });

  it('says when VS Code is not on this Mac', async () => {
    engine = startTestEngine();
    render(<App />);
    act(() => useUi.getState().openDialog({ kind: 'importVsCode' }));
    const dialog = await screen.findByRole('dialog', { name: 'Import from VS Code' });
    expect(await within(dialog).findByText(/VS Code isn’t set up on this Mac/, {}, slow)).toBeTruthy();
    expect(within(dialog).getByRole('button', { name: 'Import' }).hasAttribute('disabled')).toBe(true);
  });

  it('describes the last import in one line', () => {
    expect(lastImportText(null)).toMatch(/^Bring your settings/);
    expect(
      lastImportText({
        at: 1,
        settings: 3,
        keybindings: 0,
        snippets: 0,
        extensions: { total: 0, onOpenVsx: 0, installed: 0 },
      }),
    ).toBe('Settings.');
  });

  it("keeps a change made in one space's editor at that space until you move it up", async () => {
    engine = startTestEngine();
    const spaceId = engine.spaceId;
    shareUserFile(spaceId, {
      type: 'strukt-editor-user-file',
      file: 'settings',
      content: '{ "editor.fontSize": 15 }',
    });
    const merged = () =>
      window
        .strukt!.query<{ settings: string }>('editor.userData', { spaceId })
        .then((d) => JSON.parse(d.settings));
    await waitFor(async () => expect(await merged()).toMatchObject({ 'editor.fontSize': 15 }));
    // The app's settings, and so every other space, are unchanged.
    expect(engine.userData.settings()).toEqual({});
    const rows = await window.strukt!.query<{ key: string; source: string }[]>('editor.layers', { spaceId });
    expect(rows.find((r) => r.key === 'editor.fontSize')).toMatchObject({ source: 'space' });
    await window.strukt!.write('editor.promote', {
      key: 'editor.fontSize',
      from: { scope: 'space', id: spaceId },
      to: 'app',
    });
    expect(engine.userData.settings()).toEqual({ 'editor.fontSize': 15 });
  });

  it('keeps snippet files you make in one editor for every space, and forgets deleted ones', async () => {
    engine = startTestEngine();
    const body = '{ "log": { "prefix": "log", "body": "console.log($1)" } }';
    shareSnippet('spc_a', { type: 'strukt-editor-user-snippet', name: 'mine.code-snippets', content: body });
    await waitFor(() => expect(engine!.userData.read().snippets).toEqual({ 'mine.code-snippets': body }));
    shareSnippet('spc_a', { type: 'strukt-editor-user-snippet', name: 'mine.code-snippets', content: null });
    await waitFor(() => expect(engine!.userData.read().snippets).toEqual({}));
  });
});
