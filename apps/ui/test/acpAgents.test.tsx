/** Settings › Connections › Experimental integrations › Add an ACP agent (D26.6) and its sign-in (D26.5). */
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useWorkspace } from '../src/data/workspace';
import { splitArgs } from '../src/work/AcpAgents';
import { ExperimentalIntegrations } from '../src/work/ExperimentalIntegrations';
import type { ExperimentalIntegrationView } from '../src/work/types';

afterEach(() => {
  delete (window as { strukt?: unknown }).strukt;
  useWorkspace.setState({ source: 'sample' });
});

const LOCAL: ExperimentalIntegrationView = {
  id: 'acp-my-agent',
  kind: 'agent',
  displayName: 'My agent',
  description: 'A local command through the Agent Client Protocol',
  on: false,
  gaps: ['Usage is estimated', 'May run commands itself, not through Strukt'],
  places: { space: true, home: true, review: true },
  runsIn: 'Spaces, Home and reviews',
  local: {
    command: '/usr/local/bin/my-agent',
    args: ['acp', '--quiet mode'],
    stateDir: '~/.my-agent',
    keyEnv: 'MY_KEY',
  },
};

async function open() {
  await userEvent.click(screen.getByRole('button', { name: /Experimental integrations/ }));
}

describe('Add an ACP agent', () => {
  it('splits arguments on spaces and keeps quoted ones together', () => {
    expect(splitArgs('acp --model "big one" \'x y\'')).toEqual(['acp', '--model', 'big one', 'x y']);
    expect(splitArgs('   ')).toEqual([]);
  });

  it('adds one on sample data and shows what it runs, with no undefined', async () => {
    render(<ExperimentalIntegrations />);
    await open();
    await userEvent.click(await screen.findByRole('button', { name: 'Add an ACP agent' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add an ACP agent' });
    const add = within(dialog).getByRole('button', { name: 'Add agent' }) as HTMLButtonElement;
    expect(add.disabled).toBe(true);
    await userEvent.type(within(dialog).getByLabelText('Name'), 'Local helper');
    await userEvent.type(within(dialog).getByLabelText('Program'), '/opt/helper/bin/helper');
    await userEvent.type(within(dialog).getByLabelText('Arguments'), 'acp --stdio');
    await userEvent.type(within(dialog).getByLabelText('State folder'), '~/.helper');
    // A key without its variable can't be added.
    await userEvent.type(within(dialog).getByLabelText('Key'), 'sk-12345678');
    expect(add.disabled).toBe(true);
    expect(within(dialog).getByText('Name its variable first.')).toBeTruthy();
    await userEvent.type(within(dialog).getByLabelText('Key variable'), 'HELPER_KEY');
    expect(add.disabled).toBe(false);
    await userEvent.click(add);
    const card = await screen.findByRole('region', { name: 'Local helper' });
    expect(within(card).getByText('/opt/helper/bin/helper acp --stdio')).toBeTruthy();
    expect(within(card).getByText('May run commands itself, not through Strukt')).toBeTruthy();
    expect(within(card).getByText('Experimental')).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/undefined|null|NaN|;/);
    // Its state folder and key are in its details dialog, not on the card.
    expect(within(card).queryByText('~/.helper')).toBeNull();
    await userEvent.click(within(card).getByRole('button', { name: /Details/ }));
    const details = await screen.findByRole('dialog', { name: 'Local helper' });
    expect(within(details).getByText('~/.helper')).toBeTruthy();
    expect(within(details).getByText('HELPER_KEY')).toBeTruthy();
    expect(details.textContent).not.toMatch(/undefined|null|NaN|;/);
  });

  it('sends it to the engine confirmed, with the key going only there', async () => {
    const query = vi.fn().mockResolvedValue({ enabled: true, integrations: [] });
    const write = vi
      .fn()
      .mockResolvedValue({ id: 'acp-my-agent', state: { enabled: true, integrations: [LOCAL] } });
    (window as unknown as { strukt: unknown }).strukt = { query, write };
    useWorkspace.setState({ source: 'engine' });
    render(<ExperimentalIntegrations />);
    await open();
    await userEvent.click(await screen.findByRole('button', { name: 'Add an ACP agent' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add an ACP agent' });
    await userEvent.type(within(dialog).getByLabelText('Name'), 'My agent');
    await userEvent.type(within(dialog).getByLabelText('Program'), 'my-agent');
    await userEvent.type(within(dialog).getByLabelText('State folder'), '~/.my-agent');
    await userEvent.type(within(dialog).getByLabelText('Key variable'), 'MY_KEY');
    await userEvent.type(within(dialog).getByLabelText('Key'), 'sk-abcdefgh');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add agent' }));
    await waitFor(() =>
      expect(write).toHaveBeenCalledWith('integrations.addAcpAgent', {
        name: 'My agent',
        command: 'my-agent',
        args: [],
        stateDir: '~/.my-agent',
        keyEnv: 'MY_KEY',
        key: 'sk-abcdefgh',
        confirmed: true,
      }),
    );
    const card = await screen.findByRole('region', { name: 'My agent' });
    expect(within(card).getByText('/usr/local/bin/my-agent acp "--quiet mode"')).toBeTruthy();
    expect(card.textContent).not.toContain('sk-abcdefgh');
  });

  it('checks it, and signs in in Terminal only after the confirm', async () => {
    const query = vi.fn().mockResolvedValue({ enabled: true, integrations: [LOCAL] });
    const write = vi.fn(async (path: string) =>
      path === 'integrations.checkAcpAgent'
        ? {
            id: LOCAL.id,
            ok: true,
            agent: { name: 'My agent', version: '2.0.0' },
            protocolVersion: 1,
            authMethods: [
              { id: 'key', name: 'API key', description: null, terminal: false },
              { id: 'login', name: 'Browser sign-in', description: 'Opens your browser', terminal: true },
            ],
            problem: null,
          }
        : { id: LOCAL.id, command: '/usr/local/bin/my-agent acp login' },
    );
    (window as unknown as { strukt: unknown }).strukt = { query, write };
    useWorkspace.setState({ source: 'engine' });
    render(<ExperimentalIntegrations />);
    await open();
    const card = await screen.findByRole('region', { name: 'My agent' });
    await userEvent.click(within(card).getByRole('button', { name: 'Check' }));
    expect(await within(card).findByText('Started: My agent 2.0.0')).toBeTruthy();
    expect(within(card).getByText('API key, Browser sign-in')).toBeTruthy();
    await userEvent.click(within(card).getByRole('button', { name: 'Sign in' }));
    const dialog = await screen.findByRole('dialog', { name: 'Sign in to My agent?' });
    expect(dialog.textContent).toContain('outside Strukt’s sandbox');
    expect(write).not.toHaveBeenCalledWith('integrations.acpSignIn', expect.anything());
    await userEvent.click(within(dialog).getByRole('button', { name: 'Open Terminal' }));
    await waitFor(() =>
      expect(write).toHaveBeenCalledWith('integrations.acpSignIn', {
        id: LOCAL.id,
        methodId: 'login',
        confirmed: true,
      }),
    );
    expect(document.body.textContent).not.toMatch(/undefined|NaN|;/);
  });

  it('removes it only after the confirm', async () => {
    const query = vi.fn().mockResolvedValue({ enabled: true, integrations: [LOCAL] });
    const write = vi.fn().mockResolvedValue({ enabled: true, integrations: [] });
    (window as unknown as { strukt: unknown }).strukt = { query, write };
    useWorkspace.setState({ source: 'engine' });
    render(<ExperimentalIntegrations />);
    await open();
    const card = await screen.findByRole('region', { name: 'My agent' });
    await userEvent.click(within(card).getByRole('button', { name: 'More for My agent' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Remove…' }));
    expect(write).not.toHaveBeenCalled();
    await userEvent.click(await screen.findByRole('button', { name: 'Remove My agent' }));
    await waitFor(() => expect(write).toHaveBeenCalledWith('integrations.removeAcpAgent', { id: LOCAL.id }));
    await waitFor(() => expect(screen.queryByRole('region', { name: 'My agent' })).toBeNull());
  });
});
