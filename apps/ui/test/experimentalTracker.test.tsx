/** Settings › Connections › Experimental integrations: an experimental tracker (Jira) connects from its card. */
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useWorkspace } from '../src/data/workspace';
import { ExperimentalIntegrations } from '../src/work/ExperimentalIntegrations';
import type { ExperimentalIntegrationView, ExperimentalState } from '../src/work/types';

afterEach(() => {
  delete (window as { strukt?: unknown }).strukt;
  useWorkspace.setState({ source: 'sample' });
});

const JIRA = (
  connection: ExperimentalIntegrationView['connection'],
  on = true,
): ExperimentalIntegrationView => ({
  id: 'jira',
  kind: 'tracker',
  displayName: 'Jira',
  description: 'Tracker: assigned issues, transitions, comments and fields, on Jira Cloud',
  on,
  gaps: [],
  places: null,
  runsIn: null,
  local: null,
  connection,
});

const FIELDS = [
  { id: 'site', label: 'Site', placeholder: 'https://your-team.atlassian.net' },
  { id: 'email', label: 'Email', placeholder: 'you@example.com' },
];
const notConnected = { state: 'not_connected' as const, account: null, error: null, accountFields: FIELDS };
const connected = { ...notConnected, state: 'connected' as const, account: 'riley@acme.example' };

function engine(first: ExperimentalState, after: ExperimentalState) {
  let current = first;
  const query = vi.fn(async () => current);
  const write = vi.fn(async (path: string) => {
    if (path === 'integrations.connect') current = after;
    if (path === 'integrations.disconnect') current = first;
    return {};
  });
  (window as unknown as { strukt: unknown }).strukt = { query, write };
  useWorkspace.setState({ source: 'engine' });
  return { query, write };
}

async function open() {
  await userEvent.click(screen.getByRole('button', { name: /Experimental integrations/ }));
}

describe('An experimental tracker’s card', () => {
  it('connects with the site, email and API token, then shows who it is signed in as', async () => {
    const { write } = engine(
      { enabled: true, integrations: [JIRA(notConnected)] },
      { enabled: true, integrations: [JIRA(connected)] },
    );
    render(<ExperimentalIntegrations />);
    await open();
    const card = await screen.findByRole('region', { name: 'Jira' });
    expect(within(card).getByText('Not connected')).toBeTruthy();
    await userEvent.click(within(card).getByRole('button', { name: 'Connect…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Connect Jira' });
    const save = within(dialog).getByRole('button', { name: 'Save and connect' }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    await userEvent.type(within(dialog).getByLabelText('Site'), 'https://acme.atlassian.net');
    await userEvent.type(within(dialog).getByLabelText('Email'), 'riley@acme.example');
    expect(save.disabled).toBe(true);
    await userEvent.type(within(dialog).getByLabelText('API token'), 'ATATT-token-1234');
    expect(save.disabled).toBe(false);
    expect(document.body.textContent).not.toMatch(/undefined|NaN/);
    await userEvent.click(save);
    await waitFor(() =>
      expect(write).toHaveBeenCalledWith('integrations.connect', {
        providerId: 'jira',
        method: 'api_key',
        site: 'https://acme.atlassian.net',
        email: 'riley@acme.example',
        secret: 'ATATT-token-1234',
      }),
    );
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Connect Jira' })).toBeNull());
    const after = await screen.findByRole('region', { name: 'Jira' });
    expect(await within(after).findByText('Connected as riley@acme.example')).toBeTruthy();
    expect(within(after).getByRole('button', { name: 'Disconnect' })).toBeTruthy();
  });

  it('keeps the dialog open with Jira’s message when connecting fails', async () => {
    const { write } = engine(
      { enabled: true, integrations: [JIRA(notConnected)] },
      { enabled: true, integrations: [JIRA(notConnected)] },
    );
    write.mockRejectedValueOnce(new Error('Jira didn’t accept the email and API token.'));
    render(<ExperimentalIntegrations />);
    await open();
    await userEvent.click(
      within(await screen.findByRole('region', { name: 'Jira' })).getByRole('button', { name: 'Connect…' }),
    );
    const dialog = await screen.findByRole('dialog', { name: 'Connect Jira' });
    await userEvent.type(within(dialog).getByLabelText('Site'), 'acme.atlassian.net');
    await userEvent.type(within(dialog).getByLabelText('Email'), 'riley@acme.example');
    await userEvent.type(within(dialog).getByLabelText('API token'), 'ATATT-wrong-0000');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save and connect' }));
    expect(await within(dialog).findByRole('alert')).toHaveProperty(
      'textContent',
      'Jira didn’t accept the email and API token.',
    );
  });

  it('disconnects after a confirm', async () => {
    const { write } = engine(
      { enabled: true, integrations: [JIRA(connected)] },
      { enabled: true, integrations: [JIRA(connected)] },
    );
    render(<ExperimentalIntegrations />);
    await open();
    await userEvent.click(
      within(await screen.findByRole('region', { name: 'Jira' })).getByRole('button', { name: 'Disconnect' }),
    );
    const confirm = await screen.findByRole('dialog', { name: 'Disconnect Jira?' });
    await userEvent.click(within(confirm).getByRole('button', { name: 'Disconnect Jira' }));
    await waitFor(() =>
      expect(write).toHaveBeenCalledWith('integrations.disconnect', { providerId: 'jira' }),
    );
  });

  it('shows no connection while it is off', async () => {
    engine(
      { enabled: true, integrations: [JIRA(null, false)] },
      { enabled: true, integrations: [JIRA(null, false)] },
    );
    render(<ExperimentalIntegrations />);
    await open();
    const card = await screen.findByRole('region', { name: 'Jira' });
    expect(within(card).queryByRole('button', { name: 'Connect…' })).toBeNull();
    expect(within(card).queryByText('Not connected')).toBeNull();
  });
});
