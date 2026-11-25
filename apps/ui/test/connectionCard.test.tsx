/**
 * The one connection card (R3-5): the same parts in the same places for every kind, extra info
 * in a dialog, the More menu after the status pill, and site icons for services in Discover.
 */
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { ConnectionCard, ConnectionDetails, StatusPill } from '../src/connections/ConnectionCard';
import { siteOf, siteOfConfig } from '../src/mcp/siteOf';
import { useState } from 'react';

function Demo({ onMore }: { onMore: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <ConnectionCard
      name="Acme"
      logo={<span>A</span>}
      badge={<span>Official</span>}
      subtitle="Tracker through MCP"
      status={<StatusPill tone="ok">Connected</StatusPill>}
      rows={[
        { label: 'Address', value: 'https://mcp.acme.dev', mono: true },
        null,
        { label: 'Used as', value: 'Not mapped yet', tone: 'warn' },
      ]}
      details={{ label: 'What it gives you', onOpen: () => setOpen(true) }}
      actions={<button type="button">Explore this server</button>}
      menu={[{ label: 'Settings', onSelect: onMore }]}
    >
      {open ? (
        <ConnectionDetails name="Acme" subtitle="Tracker through MCP" onClose={() => setOpen(false)}>
          <p>Issues and comments</p>
        </ConnectionDetails>
      ) : null}
    </ConnectionCard>
  );
}

describe('ConnectionCard', () => {
  it('shows the head, rows and actions, with the More menu in the head and details in a dialog', async () => {
    const onMore = vi.fn();
    const { container } = render(<Demo onMore={onMore} />);
    const card = screen.getByRole('region', { name: 'Acme' });
    const head = card.firstElementChild as HTMLElement;
    // The status pill and the More menu share the head with the name.
    expect(within(head).getByText('Connected')).toBeTruthy();
    expect(within(head).getByRole('button', { name: 'More for Acme' })).toBeTruthy();
    expect(within(card).getByText('Not mapped yet')).toBeTruthy();
    expect(within(card).queryByText('Issues and comments')).toBeNull();
    expect(container.textContent).not.toMatch(/undefined|null|NaN/);
    // Actions are the card's last row, so they line up across a row of cards.
    expect(card.lastElementChild?.textContent).toBe('Explore this server');

    await userEvent.click(within(card).getByRole('button', { name: /What it gives you/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Acme' });
    expect(within(dialog).getByText('Issues and comments')).toBeTruthy();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    await userEvent.click(within(head).getByRole('button', { name: 'More for Acme' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Settings' }));
    expect(onMore).toHaveBeenCalled();
  });
});

describe('siteOf: where a Discover result’s icon comes from', () => {
  const stdio = (command: string, ...args: string[]) => ({ transport: 'stdio' as const, command, args });
  it('uses its website, else its remote address, else its package, never a code host', () => {
    expect(siteOf({ website: 'https://acme.dev/docs', installs: [] })).toBe('https://acme.dev');
    expect(
      siteOf({
        website: 'https://github.com/acme/mcp',
        installs: [
          {
            id: 'r',
            label: 'Remote',
            command: '',
            transport: 'http',
            inputs: [],
            config: { transport: 'http', url: 'https://mcp.acme.dev/mcp' },
          },
        ],
      }),
    ).toBe('https://mcp.acme.dev');
    expect(siteOfConfig(stdio('npx', '-y', '@acme/mcp@1.2.0'))).toBe('npm:@acme/mcp');
    expect(siteOfConfig(stdio('uvx', 'acme-mcp==1.0.2'))).toBe('pypi:acme-mcp');
    expect(siteOfConfig(stdio('npx', '-y', 'mcp-remote', 'https://mcp.acme.dev/sse'))).toBe(
      'https://mcp.acme.dev',
    );
    expect(siteOfConfig(stdio('node', './server.js'))).toBeNull();
    expect(siteOf({ website: 'http://acme.dev', installs: [] })).toBeNull();
  });
});
