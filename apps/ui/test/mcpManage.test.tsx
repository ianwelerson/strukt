/**
 * Round 2 of managing MCP servers in the window: paste a config from a service's docs, a name
 * the repo has (Replace or another name), a key from the project env file (copied only after
 * you confirm), Update key and No key set, and stopping a sign-in. Every screen is checked for a
 * stray "undefined".
 */
import { serverState } from '@strukt/shared/browser';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SecretCard } from '../src/home/SetupCards';
import type { HomeAction } from '../src/home/types';
import { ChatStoreProvider, createChatStore } from '../src/home/useHome';
import { AddMcpServer } from '../src/mcp/AddMcpServer';
import { McpServerCard } from '../src/mcp/McpServerCard';
import { ServerStatus } from '../src/mcp/ServerStatus';
import st from '../src/mcp/mcp.module.css';
import { SignIn } from '../src/work/ServerSettings';

const original = window.strukt;
afterEach(() => {
  window.strukt = original;
});

const noUndefined = () => expect(document.body.textContent).not.toMatch(/undefined/);

function bridge(answers: Record<string, unknown> = {}) {
  const write = vi.fn(
    async (path: string) => answers[`write:${path}`] ?? { id: 'x', status: 'connected', error: null },
  );
  const query = vi.fn(
    async (path: string, input: { displayName?: string; config?: { url?: string; command?: string } }) => {
      if (path in answers) return answers[path];
      if (path === 'mcp.preview')
        return {
          id: 'resend',
          displayName: input.displayName,
          transport: 'stdio',
          command: input.config?.url ?? input.config?.command ?? '',
          env: [],
          runs: 'Runs it.',
          warnings: [],
          taken: false,
        };
      return null;
    },
  );
  window.strukt = { write, query } as unknown as typeof window.strukt;
  return { write, query };
}

describe('Add an MCP server from what the docs give you (UF-014)', () => {
  it('fills the form from a pasted mcpServers block and moves the key into a secret', async () => {
    const { write } = bridge();
    render(<AddMcpServer onClose={() => {}} onDone={() => {}} />);
    // Pasting is one way to fill it in, not a step: the paste area opens on request.
    expect(screen.queryByLabelText('Pasted config')).toBeNull();
    await userEvent.click(screen.getByRole('radio', { name: 'Paste from the docs' }));
    const box = screen.getByLabelText('Pasted config');
    await userEvent.click(box);
    await userEvent.paste(
      '{"mcpServers":{"resend":{"command":"npx","args":["-y","resend-mcp"],"env":{"RESEND_API_KEY":"re_live_1","SENDER":"me@example.com"}}}}',
    );
    expect(screen.getByLabelText('Name')).toHaveProperty('value', 'Resend');
    expect(screen.getByLabelText('Command')).toHaveProperty('value', 'npx -y resend-mcp');
    expect(screen.getByRole('status').textContent).toContain(
      'RESEND_API_KEY is a secret: it goes to your Keychain, never to a file.',
    );
    // The variables show in the table, still editable. The key's value is masked, marked secret.
    expect(screen.getByRole('switch', { name: 'Add custom variables' })).toHaveProperty(
      'ariaChecked',
      'true',
    );
    expect(screen.getByLabelText('variable 1 key')).toHaveProperty('value', 'RESEND_API_KEY');
    expect(screen.getByLabelText('variable 1 value')).toHaveProperty('type', 'password');
    expect(screen.getByRole('switch', { name: 'variable 1 is secret' })).toHaveProperty(
      'ariaChecked',
      'true',
    );
    expect(screen.getByLabelText('variable 2 value')).toHaveProperty('value', 'me@example.com');
    noUndefined();
    await userEvent.click(screen.getByRole('button', { name: 'Review…' }));
    expect(await screen.findByLabelText('RESEND_API_KEY')).toHaveProperty('value', 're_live_1');
    await userEvent.click(screen.getByRole('button', { name: 'Run it and connect' }));
    await waitFor(() =>
      expect(write).toHaveBeenCalledWith('mcp.add', {
        displayName: 'Resend',
        source: 'manual',
        id: 'resend',
        config: {
          transport: 'stdio',
          command: 'npx',
          args: ['-y', 'resend-mcp'],
          env: { SENDER: 'me@example.com' },
          secretEnv: ['RESEND_API_KEY'],
        },
        secrets: { RESEND_API_KEY: 're_live_1' },
        confirmed: true,
      }),
    );
  });

  it('says which field takes what, and reads an add command for a remote server', async () => {
    bridge();
    render(<AddMcpServer onClose={() => {}} onDone={() => {}} />);
    // HTTP first, and the default.
    const how = screen.getByRole('radiogroup', { name: 'How it connects' });
    expect(
      within(how)
        .getAllByRole('radio')
        .map((r) => r.textContent),
    ).toEqual(['Address (HTTP)', 'Command on this Mac', 'Address (SSE)']);
    expect(within(how).getByRole('radio', { name: 'Address (HTTP)' })).toHaveProperty('ariaChecked', 'true');
    await userEvent.click(within(how).getByRole('radio', { name: 'Command on this Mac' }));
    expect(screen.getByText('Docs that say npx, uvx or docker give a command.')).toBeTruthy();
    await userEvent.click(screen.getByRole('radio', { name: 'Paste from the docs' }));
    await userEvent.click(screen.getByLabelText('Pasted config'));
    await userEvent.paste(
      'claude mcp add --transport http resend https://mcp.resend.com/mcp --header "Authorization: Bearer <key>"',
    );
    expect(screen.getByLabelText('Address')).toHaveProperty('value', 'https://mcp.resend.com/mcp');
    expect(screen.getByText(/give an address/)).toBeTruthy();
    // Its Authorization header is its sign-in, not a custom header.
    expect(screen.getByRole('radio', { name: 'With an API key' })).toHaveProperty('ariaChecked', 'true');
    expect(screen.queryByLabelText('header 1 key')).toBeNull();
    expect(screen.getByRole('status').textContent).toContain('Paste the key at the next step.');
    noUndefined();
  });

  it('a name the repo has offers another name or Replace, and Replace says it changes the file', async () => {
    const { write } = bridge({
      'mcp.preview': {
        id: 'resend',
        displayName: 'Resend',
        transport: 'http',
        command: 'https://mcp.resend.com/mcp',
        env: [],
        runs: 'Connects over HTTP.',
        warnings: [],
        taken: false,
        repoTaken: true,
        otherId: 'resend-2',
      },
    });
    render(<AddMcpServer projectId="p1" projectName="ordre" onClose={() => {}} onDone={() => {}} />);
    await userEvent.type(screen.getByLabelText('Name'), 'Resend');
    await userEvent.click(screen.getByRole('radio', { name: 'Address (HTTP)' }));
    await userEvent.type(screen.getByLabelText('Address'), 'https://mcp.resend.com/mcp');
    await userEvent.click(screen.getByRole('button', { name: 'Review…' }));
    const box = await screen.findByRole('group', { name: 'The name is taken in the repo' });
    expect(box.textContent).toContain("The repo's .strukt/mcp.json already has resend.");
    await userEvent.click(within(box).getByRole('radio', { name: "Replace the repo's resend" }));
    expect(box.textContent).toContain(
      "The project's Connections then offers to add the change to the config space.",
    );
    await userEvent.click(screen.getByRole('button', { name: 'Replace and connect' }));
    await waitFor(() =>
      expect(write).toHaveBeenCalledWith(
        'mcp.add',
        expect.objectContaining({ id: 'resend', projectId: 'p1', replaceRepo: true }),
      ),
    );
    noUndefined();
  });
});

describe('a key from the project env (UF-009, UF-007)', () => {
  const lookup = (
    found: { name: string; path: string; empty: boolean }[],
    looked = ['apps/web/.env.local', '.env'],
  ) => ({
    'mcp.envLookup': {
      id: 'resend',
      names: ['RESEND_API_KEY'],
      projects: [{ projectId: 'p1', name: 'ordre', looked, found }],
    },
  });

  it('offers "Use RESEND_API_KEY from <path>" and copies it only after you confirm', async () => {
    const { write } = bridge(lookup([{ name: 'RESEND_API_KEY', path: 'apps/web/.env.local', empty: false }]));
    const state = serverState({
      id: 'resend',
      displayName: 'Resend',
      transport: 'stdio',
      enabled: true,
      status: 'needs_auth',
      error: "Resend needs RESEND_API_KEY before it starts. Add it in the server's settings.",
      env: [{ name: 'RESEND_API_KEY', secret: true }],
    });
    render(<ServerStatus state={state} transport="stdio" handlers={{ projectId: 'p1' }} />);
    const use = await screen.findByRole('button', { name: 'Use RESEND_API_KEY from apps/web/.env.local' });
    await userEvent.click(use);
    expect(write).not.toHaveBeenCalled();
    expect(screen.getByText(/Strukt reads the file once, now/)).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Copy to Keychain and check' }));
    await waitFor(() =>
      expect(write).toHaveBeenCalledWith('mcp.useEnvSecret', {
        id: 'resend',
        name: 'RESEND_API_KEY',
        variable: 'RESEND_API_KEY',
        projectId: 'p1',
        path: 'apps/web/.env.local',
        confirmed: true,
      }),
    );
    noUndefined();
  });

  it('says which variable is missing and where it looked', async () => {
    bridge(lookup([]));
    const state = serverState({
      id: 'resend',
      displayName: 'Resend',
      transport: 'stdio',
      enabled: true,
      status: 'needs_auth',
      error: "Resend needs RESEND_API_KEY before it starts. Add it in the server's settings.",
      env: [{ name: 'RESEND_API_KEY', secret: true }],
    });
    render(<ServerStatus state={state} transport="stdio" />);
    expect(
      await screen.findByText(
        "RESEND_API_KEY isn't set in the project's env files. Looked in apps/web/.env.local, .env. Paste it below. It stays in your Keychain for Resend.",
      ),
    ).toBeTruthy();
    noUndefined();
  });

  it("shows Update key for a key that doesn't work, and No key set with a name to add", async () => {
    const { write } = bridge(lookup([]));
    const rejected = serverState({
      id: 'resend',
      displayName: 'Resend',
      transport: 'stdio',
      enabled: true,
      status: 'needs_auth',
      error: 'Resend rejected its key. Update the key.',
      env: [{ name: 'RESEND_API_KEY', secret: true }],
    });
    const { unmount } = render(<ServerStatus state={rejected} />);
    expect(screen.getByText("Key doesn't work")).toBeTruthy();
    expect(screen.getByPlaceholderText('Saved. Paste a new value to replace it')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Update key and check' })).toBeTruthy();
    unmount();
    const none = serverState({
      id: 'resend',
      displayName: 'Resend',
      transport: 'stdio',
      enabled: true,
      status: 'needs_auth',
      error: 'Resend has no key set. It likely reads RESEND_API_KEY. Add it.',
      env: [],
    });
    render(<ServerStatus state={none} transport="stdio" />);
    expect(screen.getByText('No key set')).toBeTruthy();
    expect(screen.getByLabelText('Variable it reads')).toHaveProperty('value', 'RESEND_API_KEY');
    // A label in words, not drawn like the variable names below it.
    expect(screen.getByText('Variable it reads').className).toBe(st.keyLabel);
    expect(screen.getByText('Variable it reads').className).not.toBe(st.secretName);
    await userEvent.type(screen.getByLabelText('RESEND_API_KEY'), 're_9');
    await userEvent.click(screen.getByRole('button', { name: 'Save to Keychain and check' }));
    expect(write).toHaveBeenCalledWith('mcp.addSecret', {
      id: 'resend',
      name: 'RESEND_API_KEY',
      value: 're_9',
    });
    noUndefined();
  });

  it("the chat's key card offers the env file and never puts the key in the chat", async () => {
    const write = vi.fn(async () => ({}));
    window.strukt = { write, query: vi.fn(async () => null) } as unknown as typeof window.strukt;
    const action: HomeAction = {
      id: 'ha_1',
      chapterId: 'c1',
      kind: 'server_secret',
      path: null,
      title: 'Resend needs its key',
      input: {},
      found: {
        serverId: 'resend',
        displayName: 'Resend',
        names: ['RESEND_API_KEY'],
        add: true,
        reason: 'Resend has no key set. It likely reads RESEND_API_KEY. Add it.',
        fromEnv: [{ projectId: 'p1', project: 'ordre', path: '.env', variable: 'RESEND_API_KEY' }],
        looked: [{ project: 'ordre', files: ['.env'] }],
      } as never,
      status: 'pending',
      result: null,
      error: null,
      createdAt: 1,
      decidedAt: null,
    };
    render(
      <ChatStoreProvider store={createChatStore('p1')}>
        <SecretCard action={action} />
      </ChatStoreProvider>,
    );
    expect(screen.getByLabelText('Variable it reads')).toHaveProperty('value', 'RESEND_API_KEY');
    await userEvent.click(screen.getByRole('button', { name: 'Use RESEND_API_KEY from .env' }));
    await userEvent.click(screen.getByRole('button', { name: 'Copy to Keychain and check' }));
    await waitFor(() =>
      expect(write).toHaveBeenCalledWith('projectChat.confirm', {
        projectId: 'p1',
        actionId: 'ha_1',
        fromEnv: { projectId: 'p1', path: '.env', variable: 'RESEND_API_KEY' },
      }),
    );
    noUndefined();
  });
});

describe('a sign-in you can stop (F-004)', () => {
  it('shows Stop waiting while it waits, and stops it', async () => {
    let finish: () => void = () => {};
    const write = vi.fn(async (path: string) => {
      if (path === 'mcp.signIn') await new Promise<void>((r) => (finish = r));
      if (path === 'mcp.cancelSignIn') finish();
      return {};
    });
    window.strukt = { write, query: vi.fn(async () => null) } as unknown as typeof window.strukt;
    render(<SignIn server={{ id: 'docs', displayName: 'Docs', oauth: true }} />);
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Stop waiting' }));
    expect(write).toHaveBeenCalledWith('mcp.cancelSignIn', { id: 'docs' });
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Stop waiting' })).toBeNull());
    noUndefined();
  });
});

describe('a server row says who publishes it (with ADR 0040)', () => {
  const row = (origin: Record<string, unknown>) => ({
    id: 'resend',
    displayName: 'Resend',
    source: 'manual' as const,
    registryName: null,
    transport: 'http' as const,
    command: 'https://mcp.resend.com/mcp',
    env: [],
    category: 'email',
    enabled: true,
    status: 'connected' as const,
    error: null,
    checkedAt: null,
    tools: ['send_email'],
    suggestedCategory: 'email' as const,
    mapping: null,
    providerId: null,
    tested: false as const,
    confirmedAt: 1,
    origin: origin as never,
  });

  it('shows Official beside the name, or who a third-party one runs through', () => {
    window.strukt = { write: vi.fn(), query: vi.fn(async () => null) } as unknown as typeof window.strukt;
    const { unmount } = render(
      <McpServerCard
        layout="row"
        server={row({
          official: true,
          service: 'Resend',
          publisher: 'Resend',
          gateway: false,
          basis: 'known',
        })}
        onChanged={() => {}}
      />,
    );
    expect(screen.getByText('Official')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Edit Resend' })).toBeTruthy();
    unmount();
    render(
      <McpServerCard
        layout="row"
        server={row({
          official: false,
          service: 'Resend',
          publisher: 'MCP Armory',
          gateway: false,
          basis: 'registry',
        })}
        onChanged={() => {}}
      />,
    );
    expect(screen.queryByText('Official')).toBeNull();
    expect(document.body.textContent).toContain('MCP Armory');
    noUndefined();
  });
});
