/**
 * Settings › Setup and health: each Change opens that one setting (the AI sign-in, the folder
 * picker, Connections), never the whole setup flow.
 */
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { DEFAULT_FEATURES, type StruktBridge } from '@strukt/shared/browser';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Onboarding } from '../src/setup/Onboarding';
import { SetupHealth } from '../src/setup/SetupHealth';
import { useWorkspace } from '../src/data/workspace';
import { useUi } from '../src/store';

const ANSWERS: Record<string, unknown> = {
  'setup.state': {
    done: true,
    completedAt: 1,
    codeFolder: '/Users/me/Code',
    suggestedFolder: '/Users/me/Code',
    projects: 2,
  },
  'setup.requirements': [
    { id: 'git', label: 'git', state: 'ok', detail: '2.47', required: true },
    { id: 'ai', label: 'Claude', state: 'ok', detail: 'API key in the Keychain', required: true },
  ],
  'setup.claudeCli': { installed: true, loggedIn: true, method: 'claude.ai', plan: 'max' },
  'settings.get': { 'ai.claudeAuth': 'api_key' },
  health: { version: '0.1.0', uptimeMs: 3_600_000, pid: 1 },
  'editor.status': { state: 'running', lastError: null },
  'integrations.list': [
    {
      id: 'github',
      kind: 'code_host',
      displayName: 'GitHub',
      description: null,
      auth: 'token',
      authMethods: [],
      tested: true,
      state: 'connected',
      account: 'me',
      method: 'gh',
      error: null,
      connectedAt: 1,
    },
  ],
  'claude.connection': { connected: true },
};

const chooseCodeFolder = vi.fn(async () => ({ folder: '/Users/me/Work', repos: [] }));
const bridge = {
  query: async (path: string) => ANSWERS[path] ?? null,
  write: vi.fn(async () => ({})),
  permissions: async () => ({ screen: 'unknown' }),
  chooseCodeFolder,
} as unknown as StruktBridge;

beforeEach(() => {
  useUi.setState({
    dialog: null,
    settingsSection: 'setup',
    features: { ...DEFAULT_FEATURES },
  });
  (window as { strukt?: StruktBridge }).strukt = bridge;
});
afterEach(() => {
  delete (window as { strukt?: StruktBridge }).strukt;
});

const both = () => (
  <>
    <SetupHealth />
    <Onboarding />
  </>
);

describe('Settings › Setup and health', () => {
  it('Change on Claude opens the AI sign-in alone, not the setup flow', async () => {
    render(both());
    const row = (await screen.findByText('API key in the Keychain')).closest('div')!;
    await userEvent.click(within(row).getByRole('button', { name: 'Change' }));
    expect(useUi.getState().dialog).toEqual({ kind: 'aiSignIn' });
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('AI provider')).toBeTruthy();
    expect(within(dialog).getByRole('radio', { name: /Anthropic API key/ })).toBeTruthy();
    // No wizard: no steps, no Continue.
    expect(within(dialog).queryByText('Welcome to Strukt')).toBeNull();
    expect(within(dialog).queryByRole('button', { name: /Continue|Get started/ })).toBeNull();
    expect(document.body.textContent).not.toContain('undefined');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(useUi.getState().dialog).toBeNull();
  });

  it('Change on the code folder opens the folder picker and shows the new folder', async () => {
    render(both());
    await screen.findByText('~/Code');
    const group = screen.getByText('Default folder for new projects').closest('div')!.parentElement!;
    await userEvent.click(within(group).getByRole('button', { name: 'Change' }));
    expect(chooseCodeFolder).toHaveBeenCalled();
    expect(await screen.findByText('~/Work')).toBeTruthy();
    expect(useUi.getState().dialog).toBeNull();
  });

  it('lists the other project folders, adds one with the folder picker and removes one', async () => {
    let others = ['/Users/me/Side'];
    const addProjectFolder = vi.fn(async () => {
      others = [...others, '/Users/me/Clients'];
      return { folder: '/Users/me/Clients', repos: [] };
    });
    const write = vi.fn(async (_path: string, input: { folder: string }) => {
      others = others.filter((f) => f !== input.folder);
      return { folders: ['/Users/me/Code', ...others] };
    });
    (window as { strukt?: StruktBridge }).strukt = {
      ...bridge,
      query: async (path: string) =>
        path === 'setup.state'
          ? { ...(ANSWERS['setup.state'] as object), projectFolders: others }
          : (ANSWERS[path] ?? null),
      write,
      addProjectFolder,
    } as unknown as StruktBridge;
    render(<SetupHealth />);
    expect(await screen.findByText('Default folder for new projects')).toBeTruthy();
    expect(screen.getByText('Also look for projects in')).toBeTruthy();
    expect(await screen.findByText('~/Side')).toBeTruthy();

    await userEvent.click(screen.getByRole('button', { name: 'Add folder…' }));
    expect(addProjectFolder).toHaveBeenCalled();
    expect(await screen.findByText('~/Clients')).toBeTruthy();

    await userEvent.click(screen.getByRole('button', { name: 'Remove ~/Side' }));
    expect(write).toHaveBeenCalledWith('setup.removeProjectFolder', { folder: '/Users/me/Side' });
    await waitFor(() => expect(screen.queryByText('~/Side')).toBeNull());
    expect(screen.getByText('~/Clients')).toBeTruthy();
    expect(document.body.textContent).not.toContain('undefined');
  });

  it('says only the default folder is looked in when there are no others', async () => {
    render(<SetupHealth />);
    expect(await screen.findByText(/Only the default folder/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Add folder…' })).toBeTruthy();
  });

  it('Change on a connected resource opens Settings › Connections', async () => {
    render(both());
    const row = (await screen.findByText('Connected as me')).closest('div')!;
    await userEvent.click(within(row).getByRole('button', { name: 'Change' }));
    expect(useUi.getState().settingsSection).toBe('connections');
    expect(useUi.getState().dialog).toBeNull();
  });

  it('no Change button opens the setup flow', async () => {
    render(both());
    await screen.findByText('Connected as me');
    await waitFor(() => expect(screen.getAllByRole('button', { name: 'Change' }).length).toBe(3));
    for (const button of screen.getAllByRole('button', { name: 'Change' })) {
      useUi.setState({ dialog: null, settingsSection: 'setup' });
      await userEvent.click(button);
      expect(useUi.getState().dialog?.kind).not.toBe('setup');
    }
    expect(document.body.textContent).not.toContain('undefined');
  });

  it("lists spaces whose git hooks won't run, and Set up hooks fixes one", async () => {
    const was = useWorkspace.getState();
    useWorkspace.setState({
      source: 'engine',
      spaces: [{ ...was.spaces[0]!, id: 's1', title: 'Checkout fix' }],
    });
    let fixed = false;
    const write = vi.fn(async () => {
      fixed = true;
      return { spaceId: 's1', missing: null, canFix: false };
    });
    (window as { strukt?: StruktBridge }).strukt = {
      ...bridge,
      query: async (path: string) =>
        path === 'spaces.hooksProblems'
          ? fixed
            ? []
            : [{ spaceId: 's1', missing: '.husky/_', canFix: true }]
          : (ANSWERS[path] ?? null),
      write,
    } as unknown as StruktBridge;
    render(<SetupHealth />);
    expect(await screen.findByText("Git hooks won't run in this space: .husky/_ is missing.")).toBeTruthy();
    expect(screen.getByText('Checkout fix')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Set up hooks' }));
    expect(write).toHaveBeenCalledWith('spaces.fixHooks', { spaceId: 's1' });
    await waitFor(() => expect(screen.queryByText(/Git hooks won't run/)).toBeNull());
    expect(document.body.innerHTML).not.toContain('undefined');
    useWorkspace.setState(was);
  });
});
