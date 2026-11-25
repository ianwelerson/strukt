import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ProjectConnections } from '../src/project/Connections';
import { useWorkspace } from '../src/data/workspace';

const server = (over: Record<string, unknown>) => ({
  id: 'deploys',
  displayName: 'Deploys',
  source: 'repo',
  registryName: null,
  transport: 'stdio',
  command: 'npx -y deploys-mcp',
  env: [{ name: 'DEPLOYS_TOKEN', value: null, secret: true }],
  category: 'other',
  enabled: true,
  status: 'connected',
  error: null,
  checkedAt: null,
  tools: ['list_deployments', 'redeploy'],
  suggestedCategory: 'other',
  mapping: null,
  providerId: null,
  tested: false,
  confirmedAt: 1,
  scope: 'project',
  projectId: 'p_whole',
  repoKey: 'deploys',
  oauth: false,
  readOnlyTools: 1,
  resources: 2,
  from: 'repo',
  off: false,
  repoState: 'ok',
  ...over,
});

const original = window.strukt;
afterEach(() => {
  window.strukt = original;
});

describe('Project › Connections', () => {
  it("lists the project's servers, the repo's waiting ones and the app's, and asks before running", async () => {
    useWorkspace.setState({
      projects: [
        { id: 'p_whole', name: 'harbor', appPath: '.', repoPath: '/r/harbor' },
        { id: 'p_web', name: 'web', appPath: 'apps/web', repoPath: '/r/harbor' },
      ] as never,
    });
    const write = vi.fn(async () => ({}));
    window.strukt = {
      ...original!,
      query: vi.fn(async (path: string) => {
        if (path === 'mcp.projectRecommendations')
          return [
            {
              key: 'k',
              repo: 'web',
              service: 'Sentry',
              category: 'observability',
              search: 'sentry',
              title: 'web uses Sentry',
              detail: 'Found `@sentry/nextjs` in apps/web.',
            },
          ];
        return {
          servers: [
            server({}),
            server({ id: 'docs', displayName: 'Docs', from: 'app', scope: 'app', env: [] }),
          ],
          pending: [
            {
              key: 'posthog',
              dismissKey: 'repo-server:/r/harbor:posthog',
              hash: 'fedcba9876543210',
              displayName: 'PostHog',
              reason: 'new',
              preview: {
                id: 'posthog',
                displayName: 'PostHog',
                transport: 'stdio',
                command: 'npx -y @posthog/mcp-server',
                env: [],
                runs: 'Downloads the package from npm and runs it on your Mac.',
                warnings: ["From the repo's .strukt/mcp.json."],
              },
              secrets: ['POSTHOG_API_KEY'],
              oauth: false,
            },
          ],
        };
      }) as never,
      write: write as never,
    };
    render(<ProjectConnections projectId="p_web" />);
    const card = await screen.findByRole('region', { name: 'Deploys' });
    // One row: its name, where it comes from and runs, its state and tool count.
    expect(within(card).getByText(/From harbor \(whole repo\)/)).toBeTruthy();
    expect(within(card).getByText('2 tools')).toBeTruthy();
    expect(within(card).getByText('Connected')).toBeTruthy();
    expect(within(card).queryByText('2 tools, 1 read-only, 2 resources')).toBeNull();
    // The rest opens in a dialog, so the rows never move.
    await userEvent.click(within(card).getByRole('button', { name: 'Show Deploys details' }));
    const details = await screen.findByRole('dialog', { name: 'Deploys' });
    expect(within(details).getByRole('region', { name: 'Connection' })).toBeTruthy();
    expect(within(details).getByText('DEPLOYS_TOKEN in the Keychain')).toBeTruthy();
    expect(details.textContent).not.toMatch(/undefined/);
    await userEvent.click(within(details).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByText('web uses Sentry')).toBeTruthy();
    const app = screen.getByRole('region', { name: 'From the app' });
    expect(within(app).getByText('Docs')).toBeTruthy();

    // The same card as Settings: the rest of its actions are in its menu.
    await userEvent.click(within(card).getByRole('button', { name: 'More for Deploys' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Turn off for web' }));
    expect(write).toHaveBeenCalledWith('mcp.setForProject', {
      id: 'deploys',
      projectId: 'p_web',
      enabled: false,
    });

    await userEvent.click(screen.getByRole('button', { name: 'Review and connect' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('npx -y @posthog/mcp-server')).toBeTruthy();
    await userEvent.type(within(dialog).getByLabelText('POSTHOG_API_KEY'), 'phk');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Run it and connect' }));
    await waitFor(() =>
      expect(write).toHaveBeenCalledWith('mcp.confirmFromRepo', {
        projectId: 'p_web',
        key: 'posthog',
        hash: 'fedcba9876543210',
        secrets: { POSTHOG_API_KEY: 'phk' },
        confirmed: true,
      }),
    );
    expect(document.body.textContent).not.toContain('undefined');
  });

  it("shows the repo file's mistakes and fixes a server by hand: a token, or a sign-in finished from a pasted address", async () => {
    useWorkspace.setState({
      projects: [{ id: 'p_whole', name: 'harbor', appPath: '.', repoPath: '/r/harbor' }] as never,
    });
    let link: { url: string; redirectUri: string } | null = null;
    let finishSignIn: () => void = () => {};
    const write = vi.fn(async (path: string) => {
      if (path === 'mcp.signIn') {
        link = {
          url: 'https://auth.docs.example/authorize?x=1',
          redirectUri: 'http://127.0.0.1:5555/callback',
        };
        await new Promise<void>((resolve) => (finishSignIn = resolve));
      }
      if (path === 'mcp.finishSignIn') finishSignIn();
      return {};
    });
    window.strukt = {
      ...original!,
      query: vi.fn(async (path: string) => {
        if (path === 'mcp.projectRecommendations') return [];
        if (path === 'mcp.signInLink') return link;
        if (path === 'mcp.config') return { transport: 'http', url: 'https://mcp.docs.example/mcp' };
        if (path === 'mcp.preview')
          return {
            id: 'docs',
            displayName: 'Docs',
            transport: 'http',
            command: 'https://mcp.docs.example/mcp',
            env: [],
            runs: 'Connects over HTTP.',
            warnings: [],
            taken: true,
          };
        if (path === 'mcp.envLookup') return { id: 'docs', names: [], projects: [] };
        return {
          servers: [
            server({
              id: 'docs',
              displayName: 'Docs',
              transport: 'http',
              command: 'https://mcp.docs.example/mcp',
              env: [],
              status: 'needs_auth',
              error: 'Docs turned the sign-in down. Sign in from its settings, or add a new token there.',
              from: 'project',
            }),
          ],
          pending: [],
          problems: [{ key: 'errors', reason: 'headers.X-Token: X-Token looks like a secret.' }],
          fileError: null,
        };
      }) as never,
      write: write as never,
    };
    render(<ProjectConnections projectId="p_whole" />);
    const card = await screen.findByRole('region', { name: 'Docs' });
    expect(screen.getByText('headers.X-Token: X-Token looks like a secret.')).toBeTruthy();
    expect(within(card).getByText(/Sign in from its settings/)).toBeTruthy();

    // The browser didn't open: the link shows to copy, and a pasted address finishes it.
    await userEvent.click(within(card).getByRole('button', { name: 'Sign in through the browser' }));
    expect(await within(card).findByRole('button', { name: 'Copy link' }, { timeout: 3000 })).toBeTruthy();
    expect(within(card).getByText('https://auth.docs.example/authorize?x=1')).toBeTruthy();
    await userEvent.type(
      within(card).getByLabelText('Address the browser ended on'),
      'http://127.0.0.1:5555/callback?code=c&state=s',
    );
    await userEvent.click(within(card).getByRole('button', { name: 'Finish sign-in' }));
    expect(write).toHaveBeenCalledWith('mcp.finishSignIn', {
      id: 'docs',
      url: 'http://127.0.0.1:5555/callback?code=c&state=s',
    });

    // Or a token by hand: Edit opens the add form with the server's own config.
    await userEvent.click(within(card).getByRole('button', { name: 'Edit Docs' }));
    const dialog = await screen.findByRole('dialog');
    await waitFor(() =>
      expect(within(dialog).getByLabelText('Address')).toHaveProperty(
        'value',
        'https://mcp.docs.example/mcp',
      ),
    );
    await userEvent.click(within(dialog).getByRole('radio', { name: 'With an API key' }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Review…' }));
    await userEvent.type(await within(dialog).findByLabelText('Authorization'), 'tok-1');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save and check' }));
    await waitFor(() =>
      expect(write).toHaveBeenCalledWith('mcp.update', {
        id: 'docs',
        displayName: 'Docs',
        config: {
          transport: 'http',
          url: 'https://mcp.docs.example/mcp',
          secretHeaders: [{ name: 'Authorization', prefix: 'Bearer ' }],
        },
        secrets: { Authorization: 'tok-1' },
        confirmed: true,
      }),
    );
    // Remove confirms first, and asks whether the repo's file changes too.
    await userEvent.click(within(card).getByRole('button', { name: 'Remove Docs' }));
    const confirm = await screen.findByRole('dialog', { name: 'Remove Docs?' });
    expect(within(confirm).getByRole('radio', { name: 'harbor only' })).toBeTruthy();
    await userEvent.click(
      within(confirm).getByRole('radio', { name: "Also from the repo's .strukt/mcp.json" }),
    );
    expect(within(confirm).getByRole('button', { name: 'Remove and change .strukt/mcp.json' })).toBeTruthy();
    await userEvent.click(within(confirm).getByRole('radio', { name: 'harbor only' }));
    await userEvent.click(within(confirm).getByRole('button', { name: 'Remove' }));
    expect(write).toHaveBeenCalledWith('mcp.remove', { id: 'docs', fromRepo: false });
    expect(document.body.textContent).not.toContain('undefined');
  });
});

describe('Project › Connections, API sources', () => {
  it('lists API sources apart from MCP servers, and says a repo entry calls an API', async () => {
    useWorkspace.setState({
      projects: [{ id: 'p_whole', name: 'harbor', appPath: '.', repoPath: '/r/harbor' }] as never,
    });
    window.strukt = {
      ...original!,
      query: vi.fn(async (path: string) => {
        if (path === 'mcp.projectRecommendations') return [];
        if (path === 'mcp.forProject')
          return {
            servers: [
              server({}),
              server({
                id: 'analytics',
                displayName: 'Analytics',
                transport: 'api',
                command: 'GET https://api.example.com/v1/stats',
                env: [{ name: 'Authorization', value: null, secret: true }],
                tools: ['fetch'],
                repoKey: 'analytics',
                resources: 0,
              }),
            ],
            pending: [
              {
                key: 'traffic',
                dismissKey: 'repo-server:/r/harbor:traffic',
                displayName: 'Traffic',
                reason: 'new',
                hash: 'abcdef0123456789',
                secrets: ['X-API-Key'],
                oauth: false,
                preview: {
                  id: 'traffic',
                  displayName: 'Traffic',
                  transport: 'api',
                  command: 'GET https://api.example.com/v1/traffic',
                  env: [],
                  runs: '',
                  warnings: [],
                },
              },
            ],
          };
        return null;
      }),
      write: vi.fn(async () => ({})),
    } as unknown as typeof window.strukt;
    render(<ProjectConnections projectId="p_whole" />);
    const apis = await screen.findByRole('region', { name: 'API sources' });
    expect(within(apis).getByText('Analytics')).toBeTruthy();
    await userEvent.click(within(apis).getByRole('button', { name: 'Show Analytics details' }));
    const details = await screen.findByRole('dialog', { name: 'Analytics' });
    expect(within(details).getByText('Request')).toBeTruthy();
    await userEvent.click(within(details).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const connected = screen.getByRole('region', { name: 'Connected' });
    expect(within(connected).queryByText('Analytics')).toBeNull();
    expect(within(connected).getByText('Deploys')).toBeTruthy();
    const waiting = screen.getByRole('region', { name: 'In the repo, waiting for you' });
    expect(waiting.textContent).toContain('An API source. Calls GET https://api.example.com/v1/traffic');
    expect(screen.getByRole('button', { name: 'Add API source' })).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/undefined/);
  });
});
