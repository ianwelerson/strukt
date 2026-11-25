import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { DEFAULT_FEATURES } from '@strukt/shared/browser';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { App } from '../src/App';
import { useWorkspace } from '../src/data/workspace';
import { useUi } from '../src/store';
import { useWork } from '../src/work/useWork';
import { startTestEngine, type TestEngine } from './engine';

let engine: TestEngine | undefined;
const slow = { timeout: 4000 };

beforeEach(() => {
  localStorage.clear();
  useUi.setState({
    route: { view: 'settings' },
    settingsSection: 'connections',
    sidebar: { space: 'rail', work: 'expanded' },
    peek: false,
    focus: false,
    switcherOpen: false,
    dialog: null,
    features: { ...DEFAULT_FEATURES },
  });
  useWork.setState({ board: null, integrations: null, error: null, toast: null });
});
afterEach(async () => {
  await engine?.close();
  engine = undefined;
  useWorkspace.setState({ source: 'sample' });
});

async function addAccount(name: string, how: 'API key' | 'Claude plan') {
  const section = await screen.findByRole('region', { name: 'Claude accounts' }, slow);
  await userEvent.click(within(section).getByRole('button', { name: 'Add an account' }));
  const dialog = await screen.findByRole('dialog', { name: 'Add a Claude account' });
  await userEvent.type(within(dialog).getByRole('textbox', { name: 'Name' }), name);
  await userEvent.click(within(dialog).getByRole('radio', { name: how }));
  await userEvent.click(within(dialog).getByRole('button', { name: 'Add account' }));
  return within(section).findByRole('region', { name: `Claude (${name})` }, slow);
}

describe('Settings › Connections › Claude accounts (D22.3)', () => {
  it('adds an account with its own key, offers it as a provider, and removes it after you confirm', async () => {
    engine = startTestEngine();
    render(<App />);
    const card = await addAccount('Work', 'API key');
    expect(within(card).getByText('Its own API key')).toBeTruthy();
    expect(within(card).getByText('Not connected yet')).toBeTruthy();
    // Not in the pickers before its key is saved.
    expect((await engine.core.ai.providers()).map((p) => p.id)).toEqual(['claude']);

    // The key field opens in a dialog, so the card stays the same size.
    await userEvent.click(within(card).getByRole('button', { name: 'Add its API key…' }));
    const keyDialog = await screen.findByRole('dialog', { name: 'API key for Claude (Work)' });
    const key = within(keyDialog).getByLabelText('Anthropic API key');
    await userEvent.type(key, 'sk-ant-bad-key-000000000000');
    await userEvent.click(within(keyDialog).getByRole('button', { name: 'Save key' }));
    expect(
      await within(keyDialog).findByText('Anthropic says this key is not valid.', {}, slow),
    ).toBeTruthy();
    await userEvent.clear(key);
    await userEvent.type(key, 'sk-ant-work-key-00000000000');
    await userEvent.click(within(keyDialog).getByRole('button', { name: 'Save key' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull(), slow);
    await waitFor(() => expect(within(card).getAllByText('Connected').length).toBeGreaterThan(0), slow);
    expect(engine.core.ai.providers().map((p) => [p.id, p.label])).toEqual([
      ['claude', 'Claude'],
      ['claude:work', 'Claude (Work)'],
    ]);
    expect(document.body.textContent).not.toContain('undefined');

    await userEvent.click(within(card).getByRole('button', { name: 'More for Claude (Work)' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Remove…' }));
    const confirm = await screen.findByRole('dialog', { name: 'Remove Claude (Work)?' });
    await userEvent.click(within(confirm).getByRole('button', { name: 'Remove Work' }));
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Claude (Work)' })).toBeNull(), slow);
    expect(engine.core.ai.providers().map((p) => p.id)).toEqual(['claude']);
  });

  it('gives a plan account’s card Connect Claude in its action row, then Reconnect once connected', async () => {
    engine = startTestEngine();
    render(<App />);
    const card = await addAccount('Side', 'Claude plan');
    expect(within(card).getByText('A Claude plan, through Connect Claude')).toBeTruthy();
    const connect = await within(card).findByRole('button', { name: 'Connect Claude…' }, slow);
    // One button, at the bottom with the other cards' actions, not in the sign-in row.
    expect(within(card).getAllByRole('button', { name: 'Connect Claude…' })).toHaveLength(1);
    expect(connect.parentElement?.lastElementChild).toBe(connect);
    expect(connect.closest('section')).toBe(card);
    expect(within(card).getByRole('button', { name: 'More for Claude (Side)' })).toBeTruthy();

    // Connected (a token pasted from Terminal): Reconnect gets a new one.
    await engine.core.claudeAccounts!.connect('side').saveToken({ token: 'sk-ant-oat01-' + 'a'.repeat(40) });
    cleanup();
    render(<App />);
    const again = await screen.findByRole('region', { name: 'Claude (Side)' }, slow);
    expect(await within(again).findByRole('button', { name: 'Reconnect…' }, slow)).toBeTruthy();
    expect(within(again).queryByRole('button', { name: 'Connect Claude…' })).toBeNull();
    expect(within(again).getAllByText('Connected').length).toBeGreaterThan(0);
    expect(document.body.textContent).not.toContain('undefined');
  });
});
