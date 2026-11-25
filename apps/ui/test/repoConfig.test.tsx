import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ConfigSpaceStatus } from '../src/projects/ConfigSpace';
import { RepoConfigView, type RepoConfigStatus } from '../src/projects/RepoConfig';
import { useUi } from '../src/store';

const STATUS: RepoConfigStatus = {
  projectId: 'p1',
  root: '/Users/me/Workspace/harbor',
  repoName: 'harbor',
  available: true,
  files: [
    { path: '.gitignore', state: 'in', what: 'Generated. Keeps local/ out of git.', pulled: false },
    { path: 'apps/web.json', state: 'changed', what: 'web: its own settings', pulled: false },
    { path: 'mcp.json', state: 'new', what: 'MCP server definitions, secret names only', pulled: false },
    { path: 'project.json', state: 'in', what: 'Settings for everyone', pulled: true },
    {
      path: 'usage.json',
      state: 'new',
      what: 'Not project config',
      pulled: false,
      problem: 'Not project config.',
    },
  ],
  pending: 2,
  pulled: ['project.json'],
  problems: [{ path: 'usage.json', reason: 'Not project config.' }],
  main: { branch: 'main', clean: false, otherChanges: 2 },
  branch: { suggested: 'strukt/config', base: 'main', committedOn: null },
  secrets: ['POSTHOG_API_KEY'],
};

const SPACE = {
  id: 'spc_1',
  title: 'Project config',
  branch: 'strukt/config',
  status: 'ready',
  ready: true,
  pr: null,
};
const NO_CONFIG_SPACE: ConfigSpaceStatus = {
  projectId: 'p1',
  available: true,
  space: null,
  waiting: [],
  toAdd: ['apps/web.json', 'mcp.json'],
  conflicts: [],
  candidates: [],
};

const original = window.strukt;
afterEach(() => {
  window.strukt = original;
});

describe('Saved in the repo', () => {
  it('shows the files, what stays local, and starts a config space with the changes after a confirm', async () => {
    let config: ConfigSpaceStatus = NO_CONFIG_SPACE;
    const write = vi.fn(async (path: string) => {
      if (path !== 'configSpace.add') return { seen: 1 };
      config = {
        ...config,
        space: { ...SPACE, ready: true },
        toAdd: [],
        waiting: [
          { path: 'apps/web.json', state: 'uncommitted' },
          { path: 'mcp.json', state: 'uncommitted' },
        ],
      };
      return {
        spaceId: 'spc_1',
        title: 'Project config',
        branch: 'strukt/config',
        started: true,
        files: ['apps/web.json', 'mcp.json'],
      };
    });
    window.strukt = {
      ...original!,
      query: vi.fn(async (path: string) =>
        path === 'repoConfig.status' ? STATUS : path === 'configSpace.status' ? config : { lines: [] },
      ) as never,
      write: write as never,
    };
    render(<RepoConfigView projectId="p1" />);
    expect(await screen.findByText('2 not in the config space')).toBeTruthy();
    expect(screen.getByText(/A pull changed .strukt\/project.json/)).toBeTruthy();
    expect(screen.getByText('Changed by a pull')).toBeTruthy();
    expect(screen.getByText('Not config')).toBeTruthy();
    expect(screen.getByText(/POSTHOG_API_KEY/)).toBeTruthy();
    // No commit straight from here: changes collect in the config space.
    expect(screen.queryByRole('button', { name: /^Commit/ })).toBeNull();

    await userEvent.click(await screen.findByRole('button', { name: 'Start a config space with 2 files' }));
    const dialog = await screen.findByRole('dialog', { name: 'Start a config space' });
    expect(within(dialog).getByText('.strukt/apps/web.json')).toBeTruthy();
    expect(within(dialog).queryByText('.strukt/usage.json')).toBeNull();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Start the config space' }));
    await waitFor(() =>
      expect(write).toHaveBeenCalledWith('configSpace.add', { projectId: 'p1', confirmed: true }),
    );
    expect(await screen.findByText(/Started Project config with 2 files/)).toBeTruthy();
    const panel = await screen.findByLabelText('Config space');
    expect(within(panel).getAllByText('Not committed')).toHaveLength(2);
    expect(screen.getAllByText('In the config space')).toHaveLength(2);
    expect(document.body.textContent).not.toContain('undefined');
  });

  it('adds to the open config space, says what is in both places, and offers a space to use', async () => {
    let config: ConfigSpaceStatus = {
      ...NO_CONFIG_SPACE,
      space: { ...SPACE, ready: true },
      toAdd: ['mcp.json'],
      waiting: [{ path: 'apps/web.json', state: 'committed' }],
      conflicts: ['rules.md'],
    };
    const write = vi.fn(async () => ({
      spaceId: 'spc_1',
      title: 'Project config',
      branch: 'strukt/config',
      started: false,
      files: ['mcp.json'],
    }));
    window.strukt = {
      ...original!,
      query: vi.fn(async (path: string) =>
        path === 'repoConfig.status' ? STATUS : path === 'configSpace.status' ? config : { lines: [] },
      ) as never,
      write: write as never,
    };
    const view = render(<RepoConfigView projectId="p1" />);
    expect(await screen.findByText('1 not in the config space')).toBeTruthy();
    expect(screen.getByText(/Changed here and in the config space: rules.md/)).toBeTruthy();
    expect(screen.getByText('Committed')).toBeTruthy();
    await userEvent.click(await screen.findByRole('button', { name: 'Add 1 file to the config space' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add to the config space' });
    expect(within(dialog).getByText(/Copied into Project config, on strukt\/config/)).toBeTruthy();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add 1 file' }));
    await waitFor(() =>
      expect(write).toHaveBeenCalledWith('configSpace.add', { projectId: 'p1', confirmed: true }),
    );
    view.unmount();

    // No config space, and a space that holds only .strukt/ changes: offered, with a confirm.
    config = {
      ...NO_CONFIG_SPACE,
      candidates: [{ id: 'spc_9', title: 'Shop config', branch: 'shop-config', files: ['project.json'] }],
    };
    render(<RepoConfigView projectId="p1" />);
    expect(await screen.findByText(/Shop config holds only .strukt\/ changes/)).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Use as the config space' }));
    const ask = await screen.findByRole('dialog', { name: 'Use Shop config as the config space?' });
    await userEvent.click(within(ask).getByRole('button', { name: 'Use as the config space' }));
    await waitFor(() =>
      expect(write).toHaveBeenCalledWith('configSpace.use', {
        projectId: 'p1',
        spaceId: 'spc_9',
        confirmed: true,
      }),
    );
    expect(document.body.textContent).not.toContain('undefined');
  });

  it('opens a file in a dialog sized for reading: what it holds, the file, its changes, copy and edit', async () => {
    const MCP_TEXT = '{\n  "version": 1,\n  "servers": {}\n}\n';
    const query = vi.fn(async (path: string, input?: { path: string }) => {
      if (path === 'repoConfig.status') return STATUS;
      if (path === 'repoConfig.diff')
        return {
          lines: [
            { kind: '-', text: '  "a": 1' },
            { kind: '+', text: '  "a": 2' },
          ],
        };
      if (input?.path === 'mcp.json')
        return {
          path: 'mcp.json',
          text: MCP_TEXT,
          truncated: false,
          format: 'json',
          own: false,
          parts: [
            {
              title: 'MCP servers',
              rows: [{ name: 'PostHog', detail: 'npx -y @posthog/mcp-server', secrets: ['POSTHOG_API_KEY'] }],
            },
          ],
        };
      return {
        path: 'apps/web.json',
        text: '{\n  "project": {}\n}\n',
        truncated: false,
        format: 'json',
        own: true,
        parts: [{ title: 'Environments', rows: [{ name: 'Staging', detail: 'From staging' }] }],
      };
    });
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    window.strukt = { ...original!, query: query as never, write: vi.fn() as never };
    const onOpenTab = vi.fn();
    useUi.setState({ route: { view: 'settings' } });
    render(<RepoConfigView projectId="p1" onOpenTab={onOpenTab} />);

    // The list is full width: each file is a row that opens it.
    await userEvent.click(await screen.findByRole('button', { name: 'View .strukt/mcp.json' }));
    let dialog = await screen.findByRole('dialog', { name: '.strukt/mcp.json' });
    const servers = await within(dialog).findByRole('region', { name: 'MCP servers' });
    expect(within(servers).getByText('PostHog')).toBeTruthy();
    expect(within(servers).getByText('npx -y @posthog/mcp-server')).toBeTruthy();
    // Secrets are named, never shown.
    expect(within(servers).getByText(/POSTHOG_API_KEY in each Mac's Keychain/)).toBeTruthy();
    // Confirm per Mac.
    expect(within(dialog).getByText(/Nothing here runs until you confirm/)).toBeTruthy();
    // New on this Mac: its changes are a tab of their own.
    expect(within(dialog).getByRole('radio', { name: 'Changes on this Mac' })).toBeTruthy();
    await userEvent.click(within(dialog).getByRole('radio', { name: 'File' }));
    const file = within(dialog).getByRole('region', { name: 'File' });
    expect(within(file).getByText('"version": 1,')).toBeTruthy();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Copy file' }));
    expect(writeText).toHaveBeenCalledWith(MCP_TEXT);
    expect(await within(dialog).findByRole('button', { name: 'Copied' })).toBeTruthy();
    expect(document.body.textContent).not.toContain('undefined');
    // Edit goes to the project's Connections.
    await userEvent.click(within(dialog).getByRole('radio', { name: 'What it holds' }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Edit in Connections' }));
    expect(useUi.getState().route).toEqual({ project: 'p1', tab: 'connections' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    // A changed file has its changes too, and its own parts open its settings tabs.
    await userEvent.click(screen.getByRole('button', { name: 'View .strukt/apps/web.json' }));
    dialog = await screen.findByRole('dialog', { name: '.strukt/apps/web.json' });
    expect(await within(dialog).findByText('Staging')).toBeTruthy();
    await userEvent.click(within(dialog).getByRole('radio', { name: 'Changes on this Mac' }));
    expect(await within(dialog).findByText('"a": 2')).toBeTruthy();
    await userEvent.click(within(dialog).getByRole('radio', { name: 'What it holds' }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Edit in Environments' }));
    expect(onOpenTab).toHaveBeenCalledWith('envs');
    expect(document.body.textContent).not.toContain('undefined');
  });
});
