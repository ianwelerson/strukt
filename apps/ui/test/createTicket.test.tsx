import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { StruktBridge } from '@strukt/shared/browser';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { answerExtRequest } from '../src/editor/extChannel';
import { useUi } from '../src/store';
import { CreateTicketDialogs, type TicketTrackers } from '../src/work/CreateTicket';

const LINEAR: TicketTrackers['trackers'][number] = {
  id: 'linear',
  name: 'Linear',
  containers: [
    { id: 'team-hbr', name: 'Harbor', key: 'HBR', labels: ['api', 'bug'] },
    { id: 'team-web', name: 'Web', key: 'WEB', labels: [] },
  ],
  preferred: 'team-hbr',
  problem: null,
};

function bridge(trackers: TicketTrackers) {
  const write = vi.fn(async () => ({
    ref: { provider: 'linear', key: 'HBR-120', url: 'https://linear.app/x/issue/HBR-120' },
    linked: false,
  }));
  window.strukt = {
    query: vi.fn(async () => trackers),
    write,
  } as unknown as StruktBridge;
  return write;
}

afterEach(() => {
  delete window.strukt;
  act(() => useUi.getState().openDialog(null));
});

describe('Create ticket', () => {
  it('says when no tracker can create, and offers to connect one', async () => {
    bridge({ trackers: [], cannotCreate: [] });
    act(() => useUi.getState().openDialog({ kind: 'createTicket' }));
    render(<CreateTicketDialogs />);
    expect(await screen.findByText('No tracker to create in')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Connect a tracker' }));
    expect(useUi.getState().settingsSection).toBe('integrations');
    expect(useUi.getState().route).toEqual({ view: 'settings' });
  });

  it('names connected trackers that cannot create', async () => {
    bridge({ trackers: [], cannotCreate: ['Jira (MCP)'] });
    act(() => useUi.getState().openDialog({ kind: 'createTicket' }));
    render(<CreateTicketDialogs />);
    expect(await screen.findByText(/Jira \(MCP\) can’t create tickets from Strukt/)).toBeTruthy();
  });

  it('opens from the editor prefilled, and creates only after you confirm', async () => {
    const write = bridge({ trackers: [LINEAR], cannotCreate: [] });
    // The editor's Create ticket command asks the app; the dialog opens with its draft.
    await act(async () => {
      await answerExtRequest('spc_1', {
        type: 'strukt-ext-request',
        id: 1,
        method: 'ticket.draft',
        params: { title: 'Round the yearly price up', description: 'In `src/price.ts`, line 4.' },
      } as never);
    });
    expect(useUi.getState().dialog).toMatchObject({ kind: 'createTicket', spaceId: 'spc_1' });
    render(<CreateTicketDialogs />);
    const title = (await screen.findByRole('textbox', { name: 'Title' })) as HTMLInputElement;
    expect(title.value).toBe('Round the yearly price up');
    expect((screen.getByRole('textbox', { name: 'Description' }) as HTMLTextAreaElement).value).toContain(
      'src/price.ts',
    );
    // The project's team is picked; its labels are offered.
    await userEvent.click(screen.getByRole('button', { name: 'bug' }));
    await userEvent.click(screen.getByRole('button', { name: 'Review ticket' }));
    expect(write).not.toHaveBeenCalled();
    expect(screen.getByText('Create this ticket in Linear?')).toBeTruthy();
    expect(screen.getByText(/It goes to Linear \(Harbor\)/)).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Create ticket' }));
    expect(write).toHaveBeenCalledWith('tickets.create', {
      tracker: 'linear',
      container: 'team-hbr',
      title: 'Round the yearly price up',
      description: 'In `src/price.ts`, line 4.',
      labels: ['bug'],
      spaceId: 'spc_1',
      confirmed: true,
    });
    expect(await screen.findByText('Created HBR-120')).toBeTruthy();
    expect(screen.getByRole('link', { name: /Open in Linear/ }).getAttribute('href')).toBe(
      'https://linear.app/x/issue/HBR-120',
    );
  });
});
