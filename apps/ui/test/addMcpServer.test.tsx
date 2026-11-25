/** The one add flow and the one server card, used by Settings and a project's Connections. */
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AddMcpServer } from '../src/mcp/AddMcpServer';
import { McpServerCard } from '../src/mcp/McpServerCard';

const original = window.strukt;
afterEach(() => {
  window.strukt = original;
});

function bridge(search: unknown = { servers: [] }) {
  const write = vi.fn(async () => ({ id: 'x', status: 'connected', error: null }));
  const query = vi.fn(async (path: string, input: { displayName?: string; config?: { url?: string } }) => {
    if (path === 'mcp.preview')
      return {
        id: 'docs',
        displayName: input.displayName,
        transport: 'sse',
        command: input.config?.url ?? '',
        env: [],
        runs: 'Connects over SSE.',
        warnings: [],
      };
    if (path === 'mcp.search') return search;
    return [];
  });
  window.strukt = { write, query } as unknown as typeof window.strukt;
  return { write, query };
}

describe('AddMcpServer', () => {
  it('adds an SSE server to a project, defined in .strukt/mcp.json, after the review', async () => {
    const { write } = bridge();
    const done = vi.fn();
    render(<AddMcpServer projectId="p1" projectName="web" onClose={() => {}} onDone={done} />);
    await userEvent.type(screen.getByLabelText('Name'), 'Docs');
    await userEvent.click(screen.getByRole('radio', { name: 'Address (SSE)' }));
    await userEvent.type(screen.getByLabelText('Address'), 'https://docs.example.test/sse');
    // A remote server's key is its sign-in: sent as Authorization, pasted at the review.
    await userEvent.click(screen.getByRole('radio', { name: 'With an API key' }));
    expect(screen.getByText(/Sent as Authorization: Bearer <key>/)).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Review…' }));
    expect(await screen.findByText('https://docs.example.test/sse')).toBeTruthy();
    expect(write).not.toHaveBeenCalled();
    await userEvent.type(screen.getByLabelText('Authorization'), 'tok');
    await userEvent.click(screen.getByRole('button', { name: 'Connect' }));
    await waitFor(() =>
      expect(write).toHaveBeenCalledWith('mcp.add', {
        displayName: 'Docs',
        source: 'manual',
        id: 'docs',
        config: {
          transport: 'sse',
          url: 'https://docs.example.test/sse',
          secretHeaders: [{ name: 'Authorization', prefix: 'Bearer ' }],
        },
        secrets: { Authorization: 'tok' },
        confirmed: true,
        projectId: 'p1',
      }),
    );
    expect(done).toHaveBeenCalled();
  });

  it("warns at review when the repo's entry leaves out a secret the registry says it needs", async () => {
    const { write } = bridge({
      servers: [
        {
          name: 'io.example/resend-mcp',
          title: 'Resend',
          installs: [
            {
              config: { transport: 'stdio', command: 'uvx', args: ['resend-mcp'] },
              inputs: [
                { name: 'RESEND_API_KEY', description: 'Your API key.', secret: true, required: true },
              ],
            },
          ],
        },
      ],
    });
    render(
      <AddMcpServer
        projectId="p1"
        repo={{
          key: 'resend',
          dismissKey: 'repo-server:/r:resend',
          displayName: 'Resend',
          reason: 'new',
          hash: 'h1',
          secrets: [],
          oauth: false,
          preview: {
            id: 'resend',
            displayName: 'Resend',
            transport: 'stdio',
            command: 'uvx resend-mcp',
            env: [],
            runs: 'Runs it.',
            warnings: [],
          },
        }}
        onClose={() => {}}
        onDone={() => {}}
      />,
    );
    const warn = await screen.findByRole('status');
    expect(warn.textContent).toContain("needs RESEND_API_KEY, but the repo's entry doesn't name it");
    expect(within(warn).getByText('From the MCP Registry: Your API key.')).toBeTruthy();
    await userEvent.type(within(warn).getByLabelText('RESEND_API_KEY'), 're_1');
    await userEvent.click(screen.getByRole('button', { name: 'Run it and connect' }));
    await waitFor(() =>
      expect(write).toHaveBeenCalledWith('mcp.addSecret', {
        id: 'resend',
        name: 'RESEND_API_KEY',
        value: 're_1',
      }),
    );
  });
});

describe('McpServerCard', () => {
  const server = {
    id: 'resend',
    displayName: 'Resend',
    source: 'repo' as const,
    registryName: null,
    transport: 'stdio' as const,
    command: 'uvx resend-mcp',
    env: [{ name: 'RESEND_API_KEY', value: null, secret: true }],
    category: 'email',
    enabled: true,
    status: 'failed' as const,
    error: "uvx isn't installed on this Mac. It comes with uv. Install uv, then check the server again.",
    checkedAt: null,
    tools: [],
    suggestedCategory: 'email' as const,
    mapping: null,
    providerId: null,
    tested: false as const,
    confirmedAt: 1,
  };

  it('shows the same state, reason and fix in Settings and on a project', () => {
    bridge();
    const { unmount } = render(<McpServerCard server={server} onChanged={() => {}} />);
    expect(screen.getByText('Needs uv')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Install uv…' })).toBeTruthy();
    unmount();
    render(
      <McpServerCard
        server={{ ...server, from: 'project', off: false, repoState: 'ok' }}
        projectId="p1"
        projectName="web"
        onChanged={() => {}}
      />,
    );
    expect(screen.getByText('Needs uv')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Install uv…' })).toBeTruthy();
    expect(screen.queryByText('Used by')).toBeNull();
  });
});

describe('Where a server goes (R3-1)', () => {
  it('says This project only or Globally, explains the difference, and keeps the control its own width', async () => {
    const { write } = bridge();
    render(<AddMcpServer projectId="p1" projectName="web" onClose={() => {}} onDone={() => {}} />);
    const where = screen.getByRole('radiogroup', { name: 'Where' });
    expect(within(where).getByRole('radio', { name: 'This project only' })).toBeTruthy();
    expect(within(where).getByRole('radio', { name: 'Globally' })).toBeTruthy();
    expect(where.textContent).not.toMatch(/Every project|\.strukt\/mcp\.json/);
    const info = screen.getByRole('button', { name: 'About Where' });
    await userEvent.hover(info);
    const tips = await screen.findAllByText(/This project only saves it in web’s \.strukt\/mcp\.json/);
    expect(tips[0]!.textContent).toContain('Globally keeps it in Strukt on this Mac, for every project.');
    expect(tips[0]!.textContent).not.toContain(';');
    // Globally adds it for every project: no projectId goes to the engine.
    await userEvent.click(within(where).getByRole('radio', { name: 'Globally' }));
    await userEvent.type(screen.getByLabelText('Name'), 'Docs');
    await userEvent.click(screen.getByRole('radio', { name: 'Address (SSE)' }));
    await userEvent.type(screen.getByLabelText('Address'), 'https://docs.example.test/sse');
    await userEvent.click(screen.getByRole('button', { name: 'Review…' }));
    await screen.findByText('https://docs.example.test/sse');
    await userEvent.click(screen.getByRole('button', { name: 'Connect' }));
    await waitFor(() =>
      expect(write).toHaveBeenCalledWith('mcp.add', expect.not.objectContaining({ projectId: 'p1' })),
    );
  });
});
