import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { OutboxDialog } from '../src/travel/Outbox';
import { useTravel, type OutboxItem } from '../src/travel/useTravel';

const item: OutboxItem = {
  id: 'out_1',
  kind: 'push',
  spaceId: 'spc_1',
  title: 'Push Rate-limit the waitlist',
  detail: 'Pushes 3 commits to hbr-14-rate-limit',
  state: 'waiting',
  attempts: 0,
  lastError: null,
  createdAt: Date.now(),
  updatedAt: Date.now(),
  sentAt: null,
  action: 'send',
};

const before = useTravel.getState();
afterEach(() => useTravel.setState(before, true));

describe('the Outbox', () => {
  it('asks before it discards an item, and Cancel keeps it', async () => {
    const discard = vi.fn(async () => {});
    useTravel.setState({
      outboxOpen: true,
      outbox: [item],
      discard,
      status: { ...before.status, offline: false },
    });
    render(<OutboxDialog />);
    const outbox = screen.getByRole('dialog', { name: 'Outbox' });
    await userEvent.click(within(outbox).getByRole('button', { name: 'Discard' }));
    const ask = await screen.findByRole('dialog', { name: 'Discard it?' });
    await userEvent.click(within(ask).getByRole('button', { name: 'Cancel' }));
    expect(discard).not.toHaveBeenCalled();

    await userEvent.click(within(outbox).getByRole('button', { name: 'Discard' }));
    const again = await screen.findByRole('dialog', { name: 'Discard it?' });
    await userEvent.click(within(again).getByRole('button', { name: 'Discard' }));
    expect(discard).toHaveBeenCalledWith('out_1');
  });
});
