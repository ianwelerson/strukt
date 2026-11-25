import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
  DEFAULT_FEATURES,
  MCP_TESTED_LABEL,
  SERVICE_STATUS_LABELS,
  serviceForProvider,
} from '@strukt/shared/browser';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/App';
import { useWorkspace } from '../src/data/workspace';
import { ConnectionRow } from '../src/setup/Onboarding';
import { IntegrationCard } from '../src/work/Integrations';
import type { IntegrationView } from '../src/work/types';
import { useUi } from '../src/store';
import { splitCommand } from '../src/mcp/AddMcpServer';
import { useMcp } from '../src/work/useMcp';
import { useWork } from '../src/work/useWork';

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
  useMcp.setState({
    servers: null,
    recommendations: [],
    results: null,
    query: '',
    searching: false,
    error: null,
  });
});

describe('Settings › Connections', () => {
  it('shows built-ins with the services list’s labels, MCP servers with who publishes them and their fit, recommendations and Discover', async () => {
    render(<App />);
    const builtIn = await screen.findByRole('region', { name: 'Built in' });
    // Each connected built-in shows its own entry's label: Ready only where a real run passed.
    // The sample's Claude signs in with the Claude CLI login, the route that is Ready.
    const built = ['claude', 'linear'].map((id) => serviceForProvider(id, 'claude_cli')!);
    for (const status of new Set(built.map((b) => b.status)))
      expect(within(builtIn).getAllByText(SERVICE_STATUS_LABELS[status]).length).toBe(
        built.filter((b) => b.status === status).length,
      );
    // The sample's GitHub isn't connected, and its pill says so instead of a label.
    const github = within(builtIn).getByRole('region', { name: 'GitHub' });
    expect(within(github).getAllByText('Not connected')).toHaveLength(2);
    expect(within(github).queryByText(SERVICE_STATUS_LABELS.tested)).toBeNull();
    const claude = within(builtIn).getByRole('region', { name: 'Claude' });
    expect(within(claude).getByText(SERVICE_STATUS_LABELS.tested)).toBeTruthy();
    expect(within(claude).getByText('Connected with Claude Max')).toBeTruthy();
    expect(within(claude).getByText('Your Claude CLI login')).toBeTruthy();
    const mcp = screen.getByRole('region', { name: 'Connected through MCP' });
    const linear = within(mcp).getByRole('region', { name: 'Linear' });
    // Cards carry only their status and the Official badge: no Tested pill (R3-5).
    expect(within(mcp).queryByText(MCP_TESTED_LABEL)).toBeNull();
    expect(within(mcp).queryByText('Community')).toBeNull();
    expect(mcp.textContent).not.toContain('hasn’t tested');
    // Both are the services' own servers.
    expect(within(linear).getByText('Official')).toBeTruthy();
    // The card says how Strukt uses it in a line. The mapping itself is in its details dialog.
    expect(within(linear).getByText('Tracker, 5 of 5 actions')).toBeTruthy();
    expect(within(linear).queryByText('getItem → get_issue')).toBeNull();
    // Sample data never shows Jira (the owner's answer 11).
    expect(mcp.textContent).not.toMatch(/jira/i);
    const bs = within(mcp).getByRole('region', { name: 'Better Stack' });
    expect(within(bs).getByText('22 tools, 0 read-only')).toBeTruthy();
    expect(within(bs).getByRole('button', { name: 'Explore this server' })).toBeTruthy();
    expect(within(bs).getByText('Official')).toBeTruthy();
    expect(screen.getByText('harbor uses Resend')).toBeTruthy();
    const discover = screen.getByRole('region', { name: 'Discover' });
    expect(await within(discover).findByText('io.github.example/bitbucket-mcp')).toBeTruthy();
    // Every third-party result says who publishes it. Only their names say Bitbucket, so no
    // comparison.
    expect(within(discover).getAllByText('Published by example on GitHub')).toHaveLength(2);
    // The logo comes from the server's own name, never its registry namespace (io.github.*).
    const logos = [...discover.querySelectorAll('[data-logo]')].map((e) => e.getAttribute('data-logo'));
    expect(logos).toContain('bitbucket');
    expect(logos).not.toContain('github');
    expect(within(discover).getByText(/exact command before anything runs/)).toBeTruthy();
    expect(document.body.textContent).not.toContain('undefined');
    await userEvent.click(within(linear).getByRole('button', { name: /What it gives you/ }));
    const details = await screen.findByRole('dialog', { name: 'Linear' });
    expect(within(details).getByText('5 of 5 actions')).toBeTruthy();
    expect(within(details).getByText('getItem → get_issue')).toBeTruthy();
    expect(details.textContent).not.toContain('undefined');
  });
});

describe('Settings › Connections add actions', () => {
  it('each list section has its add button in its own header, and the top ones stay', async () => {
    render(<App />);
    const mcp = await screen.findByRole('region', { name: 'Connected through MCP' });
    const apis = screen.getByRole('region', { name: 'API sources' });
    // Both at the top, and each again in its section's header.
    expect(screen.getAllByRole('button', { name: 'Add MCP server' })).toHaveLength(2);
    expect(screen.getAllByRole('button', { name: 'Add API source' })).toHaveLength(2);
    const header = (r: HTMLElement) => r.querySelector('h3')!.parentElement!;
    await userEvent.click(within(header(apis)).getByRole('button', { name: 'Add API source' }));
    expect(await screen.findByRole('dialog', { name: /Add an API source/ })).toBeTruthy();
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await userEvent.click(within(header(mcp)).getByRole('button', { name: 'Add MCP server' }));
    expect(await screen.findByRole('dialog')).toBeTruthy();
    expect(document.body.textContent).not.toContain('undefined');
  });
});

describe('Recommended for your repos', () => {
  it('Connect opens the service’s official server, badged Official', async () => {
    render(<App />);
    const rec = await screen.findByText('harbor uses Resend');
    const box = rec.closest('div')!.parentElement!;
    expect(within(box).getByText('Official')).toBeTruthy();
    await userEvent.click(within(box).getByRole('button', { name: 'Connect…' }));
    // The official server's dialog, not a registry match, with its Official badge after the title.
    const dialog = await screen.findByRole('dialog', { name: /^Connect Resend/ });
    const title = within(dialog).getByRole('heading', { name: /^Connect Resend/ });
    expect(within(title).getByText('Official')).toBeTruthy();
    expect(within(dialog).getByText('Published by Resend itself.', { exact: false })).toBeTruthy();
  });

  it('never picks a third-party server for you: Discover shows the matches to choose from', async () => {
    useMcp.setState({
      recommendations: [
        {
          key: 'bb',
          repo: 'demo',
          title: 'demo uses Bitbucket',
          detail: 'Found `bitbucket-pipelines.yml`.',
          service: 'Bitbucket',
          search: 'bitbucket-mcp',
          category: 'code_host',
          official: null,
          domain: null,
        },
      ],
    });
    // Keeps the sample recommendations from replacing this one.
    useMcp.setState({ load: async () => {} });
    render(<App />);
    const rec = await screen.findByText('demo uses Bitbucket');
    const box = rec.closest('div')!.parentElement!;
    expect(within(box).queryByText('Official')).toBeNull();
    await userEvent.click(within(box).getByRole('button', { name: 'Connect…' }));
    const discover = screen.getByRole('region', { name: 'Discover' });
    await waitFor(() => expect(within(discover).getByDisplayValue('bitbucket-mcp')).toBeTruthy());
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(within(discover).getAllByText(/Published by example on GitHub/).length).toBeGreaterThan(0);
  });
});

describe('Sign in with Linear', () => {
  const linear = (oauthReady: boolean): IntegrationView => ({
    id: 'linear',
    kind: 'tracker',
    displayName: 'Linear',
    description: null,
    auth: 'api_key',
    authMethods: ['api_key', 'oauth'],
    tested: true,
    state: 'not_connected',
    account: null,
    method: null,
    error: null,
    connectedAt: null,
    oauthReady,
  });
  afterEach(() => {
    delete (window as { strukt?: unknown }).strukt;
  });

  it('signs in with OAuth when an OAuth app is set up', async () => {
    const write = vi.fn().mockResolvedValue({});
    (window as unknown as { strukt: unknown }).strukt = { write, query: vi.fn().mockResolvedValue([]) };
    useWorkspace.setState({ source: 'engine' });
    render(<IntegrationCard integration={linear(true)} />);
    await userEvent.click(screen.getByRole('button', { name: 'Sign in with Linear' }));
    await waitFor(() =>
      expect(write).toHaveBeenCalledWith('integrations.connect', { providerId: 'linear', method: 'oauth' }),
    );
  });

  it('asks for an API key when no OAuth app is set up', async () => {
    render(<IntegrationCard integration={linear(false)} />);
    expect(screen.queryByRole('button', { name: 'Sign in with Linear' })).toBeNull();
    // The sign-in form opens in a dialog, so the card never grows.
    expect(screen.queryByLabelText('Linear API key')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Connect Linear…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Connect Linear' });
    expect(within(dialog).getByLabelText('Linear API key')).toBeTruthy();
    expect(within(dialog).getByText(/No Linear OAuth app is set up/)).toBeTruthy();
  });
});

describe('the GitHub card', () => {
  const github = (over: Partial<IntegrationView>): IntegrationView => ({
    id: 'github',
    kind: 'code_host',
    displayName: 'GitHub',
    description: null,
    auth: 'cli',
    authMethods: ['cli', 'api_key'],
    tested: true,
    state: 'not_connected',
    account: null,
    method: null,
    error: null,
    connectedAt: null,
    ...over,
  });
  /** The pill in the card's header, then the Status row. */
  const shown = (card: HTMLElement) => ({
    pill: card.firstElementChild!.lastElementChild!.textContent,
    status: within(card).getByText('Status').nextElementSibling!.textContent,
  });
  const engine = (gh: { action?: string } | null) => {
    const openTerminal = vi.fn().mockResolvedValue(undefined);
    const query = vi.fn((path: string) =>
      Promise.resolve(
        path === 'setup.requirements'
          ? gh
            ? [{ id: 'gh', label: 'GitHub CLI', state: 'ok', ...gh }]
            : []
          : null,
      ),
    );
    (window as unknown as { strukt: unknown }).strukt = { write: vi.fn(), query, openTerminal };
    return { openTerminal, query };
  };
  afterEach(() => {
    delete (window as { strukt?: unknown }).strukt;
  });

  it('says Ready with who it is connected as', () => {
    engine({});
    render(<IntegrationCard integration={github({ state: 'connected', method: 'cli', account: 'octo' })} />);
    const card = screen.getByRole('region', { name: 'GitHub' });
    const label = SERVICE_STATUS_LABELS[serviceForProvider('github')!.status];
    expect(shown(card)).toEqual({ pill: label, status: 'Connected as octo' });
  });

  it('says Not connected in the pill and in Status', async () => {
    const { query } = engine(null);
    render(<IntegrationCard integration={github({})} />);
    const card = screen.getByRole('region', { name: 'GitHub' });
    await waitFor(() => expect(query).toHaveBeenCalledWith('setup.requirements'));
    expect(shown(card)).toEqual({ pill: 'Not connected', status: 'Not connected' });
    expect(within(card).getByRole('button', { name: 'Use my GitHub CLI login' })).toBeTruthy();
    expect(within(card).queryByText(SERVICE_STATUS_LABELS.tested)).toBeNull();
  });

  it('says the GitHub CLI is found but not signed in, and offers to sign it in', async () => {
    const { openTerminal } = engine({ action: 'gh-auth-login' });
    render(<IntegrationCard integration={github({})} />);
    const card = screen.getByRole('region', { name: 'GitHub' });
    await waitFor(() =>
      expect(shown(card)).toEqual({ pill: 'Not signed in', status: 'GitHub CLI found, not signed in' }),
    );
    expect(within(card).queryByRole('button', { name: 'Use my GitHub CLI login' })).toBeNull();
    await userEvent.click(within(card).getByRole('button', { name: 'Sign in to the GitHub CLI…' }));
    expect(openTerminal).toHaveBeenCalledWith('gh-auth-login');
  });
});

describe("setup's Connections rows", () => {
  const view = (over: Partial<IntegrationView>): IntegrationView => ({
    id: 'linear',
    kind: 'tracker',
    displayName: 'Linear',
    description: null,
    auth: 'api_key',
    authMethods: ['api_key', 'oauth'],
    tested: true,
    state: 'not_connected',
    account: null,
    method: null,
    error: null,
    connectedAt: null,
    oauthReady: false,
    ...over,
  });
  afterEach(() => {
    delete (window as { strukt?: unknown }).strukt;
  });

  it('shows one line per provider: kind, how it is signed in, and Connect', async () => {
    render(
      <>
        <ConnectionRow
          integration={view({
            id: 'github',
            kind: 'code_host',
            displayName: 'GitHub',
            authMethods: ['cli', 'api_key'],
            state: 'connected',
            method: 'cli',
            account: 'octo',
          })}
        />
        <ConnectionRow integration={view({})} />
      </>,
    );
    expect(screen.getByText('GitHub (code host)')).toBeTruthy();
    expect(screen.getByText('Using your GitHub CLI login, octo')).toBeTruthy();
    expect(screen.getByText('Linear (tracker)')).toBeTruthy();
    expect(screen.getByText('Not connected')).toBeTruthy();
    // Only the one not connected has a button; without an OAuth app it asks for a key.
    expect(screen.getAllByRole('button')).toHaveLength(1);
    await userEvent.click(screen.getByRole('button', { name: 'Connect' }));
    expect(screen.getByLabelText('Linear API key')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByLabelText('Linear API key')).toBeNull();
  });

  it('opens the AI sign-in on its own from the Claude card, not the setup flow', async () => {
    render(
      <IntegrationCard
        integration={view({ id: 'claude', kind: 'agent', displayName: 'Claude', state: 'connected' })}
      />,
    );
    expect(screen.queryByText(/Settings › Setup and health/)).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Change sign-in' }));
    expect(useUi.getState().dialog).toEqual({ kind: 'aiSignIn' });
  });

  it('says when Code Review has no code host, and connects with the GitHub CLI login', async () => {
    const write = vi.fn().mockResolvedValue({});
    const query = vi.fn((path: string) =>
      Promise.resolve(path === 'codeReview.list' ? { items: [], hosts: [], hiddenCount: 0 } : null),
    );
    (window as unknown as { strukt: unknown }).strukt = { write, query };
    useUi.setState({ route: { view: 'reviews' } });
    const { CodeReviewView } = await import('../src/codereview/CodeReview');
    render(<CodeReviewView />);
    expect(await screen.findByRole('heading', { name: 'GitHub isn’t connected' })).toBeTruthy();
    expect(screen.getByText(/GitHub isn’t connected, so no review requests come in/)).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Use my GitHub CLI login' }));
    await waitFor(() =>
      expect(write).toHaveBeenCalledWith('integrations.connect', { providerId: 'github', method: 'cli' }),
    );
  });

  it('connects with the GitHub CLI login first', async () => {
    const write = vi.fn().mockResolvedValue({});
    (window as unknown as { strukt: unknown }).strukt = { write, query: vi.fn().mockResolvedValue([]) };
    useWorkspace.setState({ source: 'engine' });
    render(
      <ConnectionRow
        integration={view({
          id: 'github',
          kind: 'code_host',
          displayName: 'GitHub',
          authMethods: ['cli', 'api_key'],
        })}
      />,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Connect' }));
    await waitFor(() =>
      expect(write).toHaveBeenCalledWith('integrations.connect', { providerId: 'github', method: 'cli' }),
    );
  });
});

describe('splitCommand', () => {
  it('splits like a shell, keeping quoted parts whole', () => {
    expect(splitCommand(`npx -y "my server" 'a b' c`)).toEqual(['npx', '-y', 'my server', 'a b', 'c']);
  });
});
