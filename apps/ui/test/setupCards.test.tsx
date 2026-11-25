import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AddServerCard, ChoiceCard, SecretCard, SetupCard } from '../src/home/SetupCards';
import type { HomeAction } from '../src/home/types';
import { ChatStoreProvider, createChatStore } from '../src/home/useHome';

const original = window.strukt;
afterEach(() => {
  window.strukt = original;
});

const action = (over: Partial<HomeAction>): HomeAction => ({
  id: 'ha_1',
  chapterId: 'c1',
  kind: 'add_server',
  path: null,
  title: 'Add Resend',
  input: {},
  found: null,
  status: 'pending',
  result: null,
  error: null,
  createdAt: 1,
  decidedAt: null,
  ...over,
});

function mount(node: React.ReactNode) {
  const write = vi.fn(async (path: string) => (path === 'mcp.confirmFromRepo' ? { id: 'resend' } : {}));
  const query = vi.fn(async (path: string) =>
    path === 'tickets.trackers'
      ? {
          trackers: [
            {
              id: 'linear',
              name: 'Linear',
              containers: [{ id: 'WEB', name: 'Web', key: 'WEB', labels: [] }],
              preferred: 'WEB',
              problem: null,
            },
          ],
          cannotCreate: [],
        }
      : { servers: [], pending: [] },
  );
  window.strukt = { write, query } as unknown as typeof window.strukt;
  const store = createChatStore('p1');
  render(<ChatStoreProvider store={store}>{node}</ChatStoreProvider>);
  return write;
}

describe('setup cards in the chat', () => {
  it('Add server opens the shared add flow, which runs it only on Connect', async () => {
    const write = mount(
      <AddServerCard
        action={action({
          found: {
            mode: 'repo',
            key: 'resend',
            hash: 'h1',
            displayName: 'Resend',
            secrets: ['RESEND_API_KEY'],
            preview: { command: 'uvx resend-mcp', transport: 'stdio', runs: 'Runs it.', warnings: [] },
          } as never,
        })}
      />,
    );
    expect(screen.getByText('uvx resend-mcp')).toBeTruthy();
    // The card itself takes no secret: the shared flow does.
    expect(screen.queryByLabelText('RESEND_API_KEY')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Add server…' }));
    expect(screen.getByText('Connect Resend from the repo')).toBeTruthy();
    expect(write).not.toHaveBeenCalled();
    await userEvent.type(screen.getByLabelText('RESEND_API_KEY'), 're_1');
    await userEvent.click(screen.getByRole('button', { name: 'Run it and connect' }));
    await waitFor(() =>
      expect(write).toHaveBeenCalledWith('mcp.confirmFromRepo', {
        projectId: 'p1',
        key: 'resend',
        hash: 'h1',
        secrets: { RESEND_API_KEY: 're_1' },
        confirmed: true,
      }),
    );
    // The card records only the server it made, never the key.
    await waitFor(() =>
      expect(write).toHaveBeenCalledWith('projectChat.confirm', {
        projectId: 'p1',
        actionId: 'ha_1',
        done: { serverId: 'resend' },
      }),
    );
    expect(document.body.textContent).not.toMatch(/undefined/);
  });

  it('A key card uses the shared secret field and forgets the value once saved', async () => {
    const write = mount(
      <SecretCard
        action={action({
          kind: 'server_secret',
          found: { serverId: 'resend', displayName: 'Resend', names: ['RESEND_API_KEY'] } as never,
        })}
      />,
    );
    expect(screen.getByText(/Kept in your Keychain/)).toBeTruthy();
    const field = screen.getByLabelText('RESEND_API_KEY');
    await userEvent.type(field, 're_2');
    await userEvent.click(screen.getByRole('button', { name: 'Save to Keychain and check' }));
    await waitFor(() =>
      expect(write).toHaveBeenCalledWith('projectChat.confirm', {
        projectId: 'p1',
        actionId: 'ha_1',
        secrets: { RESEND_API_KEY: 're_2' },
      }),
    );
    expect((screen.getByLabelText('RESEND_API_KEY') as HTMLInputElement).value).toBe('');
  });

  it('dashboards to pick are cards, and the pick is sent back', async () => {
    const write = mount(
      <ChoiceCard
        action={action({
          kind: 'choose',
          found: {
            question: 'Which dashboards?',
            style: 'cards',
            multiple: true,
            options: [
              {
                id: 'email',
                title: 'Email health',
                detail: 'Sent and bounced',
                tools: ['resend/list-emails'],
              },
              { id: 'domains', title: 'Domains' },
            ],
          } as never,
        })}
      />,
    );
    await userEvent.click(screen.getByRole('button', { name: /Email health/ }));
    await userEvent.click(screen.getByRole('button', { name: /Domains/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Plan these 2' }));
    await waitFor(() =>
      expect(write).toHaveBeenCalledWith('projectChat.confirm', {
        projectId: 'p1',
        actionId: 'ha_1',
        choice: ['email', 'domains'],
      }),
    );
  });

  it('Link a tracker sends the tracker and team you picked', async () => {
    const write = mount(
      <SetupCard
        action={action({
          kind: 'setup',
          title: 'Link a tracker to web',
          found: {
            setup: 'link_tracker',
            project: { id: 'p1', label: 'web' },
            trackers: [
              {
                id: 'linear',
                name: 'Linear',
                problem: null,
                teams: [
                  { id: 'WEB', name: 'Web', key: 'WEB' },
                  { id: 'HBR', name: 'Harbor', key: 'HBR' },
                ],
              },
            ],
            tracker: 'linear',
            team: 'WEB',
          } as never,
        })}
      />,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Link Linear (Web)' }));
    await waitFor(() =>
      expect(write).toHaveBeenCalledWith('projectChat.confirm', {
        projectId: 'p1',
        actionId: 'ha_1',
        link: { tracker: 'linear', team: 'WEB' },
      }),
    );
  });

  it("The model card switches only this chat's model", async () => {
    const write = mount(
      <SetupCard
        action={action({
          kind: 'setup',
          title: 'Model for this chat',
          found: {
            setup: 'chat_model',
            current: { model: 'claude-opus-5-5', effort: null },
            model: 'claude-sonnet-5-5',
            effort: 'medium',
            effortSupported: true,
            models: [
              { id: 'claude-opus-5-5', label: 'Opus 5.5', efforts: ['low', 'medium', 'high'] },
              { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5', efforts: ['low', 'medium', 'high'] },
            ],
          } as never,
        })}
      />,
    );
    expect(screen.getByRole('button', { name: 'Keep Opus 5.5' })).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Switch to Sonnet 5.5' }));
    await waitFor(() =>
      expect(write).toHaveBeenCalledWith('projectChat.confirm', {
        projectId: 'p1',
        actionId: 'ha_1',
        model: { model: 'claude-sonnet-5-5', effort: 'medium' },
      }),
    );
  });

  it('Map as a tracker confirms the mapping', async () => {
    const write = mount(
      <SetupCard
        action={action({
          kind: 'setup',
          title: 'Map Jira as a tracker',
          found: { setup: 'map_tracker', serverId: 'jira', displayName: 'Jira' } as never,
        })}
      />,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Map as a tracker' }));
    await waitFor(() =>
      expect(write).toHaveBeenCalledWith('projectChat.confirm', { projectId: 'p1', actionId: 'ha_1' }),
    );
  });

  it('Create ticket opens the shared dialog prefilled from the chat', async () => {
    mount(
      <SetupCard
        action={action({
          kind: 'setup',
          title: 'Create ticket: Price rounds down',
          found: {
            setup: 'create_ticket',
            title: 'Price rounds down',
            description: 'Seen on the pricing page.',
            projectId: 'p1',
          } as never,
        })}
      />,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Open Create ticket…' }));
    await waitFor(() => expect(screen.getByDisplayValue('Price rounds down')).toBeTruthy());
    expect(screen.getByDisplayValue('Seen on the pricing page.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Review ticket' })).toBeTruthy();
  });
});
