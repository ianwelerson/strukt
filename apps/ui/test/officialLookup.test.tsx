/**
 * Looking up a service's official MCP server on its website (ADR 0040): it asks first, names the
 * site and the AI call, sends your consent, and Discover offers it only when nothing official
 * matched. Badges and publisher labels read the same everywhere.
 */
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useWorkspace } from '../src/data/workspace';
import { LookupOfficial } from '../src/mcp/LookupOfficial';
import { OfficialBadge, OriginLabel } from '../src/mcp/McpOrigin';
import { McpSections } from '../src/work/McpIntegrations';
import type { RegistryServer } from '../src/work/mcpTypes';
import { useMcp } from '../src/work/useMcp';

const original = window.strukt;
afterEach(() => {
  window.strukt = original;
  useWorkspace.setState({ source: 'sample' } as never);
  useMcp.setState({
    servers: null,
    recommendations: [],
    results: null,
    query: '',
    searching: false,
    error: null,
  });
});

const FOUND: RegistryServer = {
  name: 'dev.acme/mcp',
  title: 'Acme',
  description: 'Acme’s own MCP server.',
  version: '',
  repository: null,
  website: 'https://acme.dev/docs/mcp',
  category: 'other',
  from: 'lookup',
  origin: { official: true, service: 'Acme', publisher: 'Acme', gateway: false, basis: 'lookup' },
  installs: [
    {
      id: 'remote-0',
      label: 'Remote, sign in',
      command: 'https://mcp.acme.dev/mcp',
      transport: 'http',
      config: { transport: 'http', url: 'https://mcp.acme.dev/mcp', oauth: true },
      inputs: [],
    },
  ],
};

const THIRD_PARTY: RegistryServer = {
  name: 'io.github.someone/acme-mcp',
  title: 'acme-mcp',
  description: 'Acme tools.',
  version: '1.0.0',
  repository: null,
  website: null,
  category: 'other',
  from: 'registry',
  origin: {
    official: false,
    service: 'acme',
    publisher: 'someone on GitHub',
    gateway: false,
    basis: 'registry',
  },
  installs: [],
};

describe('the lookup prompt', () => {
  it('asks first, naming the site and the AI call, then sends your consent', async () => {
    const write = vi.fn(async () => ({
      service: 'Resend',
      domain: 'resend.com',
      server: FOUND,
      reason: null,
      pages: [],
    }));
    window.strukt = { write, query: vi.fn() } as unknown as typeof window.strukt;
    const onFound = vi.fn();
    render(<LookupOfficial service="resend" domain="resend.com" onClose={() => {}} onFound={onFound} />);
    const dialog = screen.getByRole('dialog');
    expect(dialog.textContent).toContain(
      'Look up Resend’s official MCP server on resend.com? This uses a small AI call.',
    );
    // The site is known: no field to fill.
    expect(within(dialog).queryByLabelText('Website')).toBeNull();
    expect(write).not.toHaveBeenCalled();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Look it up' }));
    expect(write).toHaveBeenCalledWith('mcp.lookupOfficial', {
      service: 'Resend',
      domain: 'resend.com',
      confirmed: true,
    });
    await waitFor(() => expect(onFound).toHaveBeenCalledWith(FOUND));
    expect(document.body.textContent).not.toContain('undefined');
  });

  it('lets you give the website, and says why when nothing checked out', async () => {
    const write = vi.fn(async () => ({
      service: 'Acme',
      domain: 'acme.io',
      server: null,
      reason: 'No page on acme.io mentions an MCP server.',
      pages: [],
    }));
    window.strukt = { write, query: vi.fn() } as unknown as typeof window.strukt;
    const onFound = vi.fn();
    render(<LookupOfficial service="acme" onClose={() => {}} onFound={onFound} />);
    const site = screen.getByLabelText('Website') as HTMLInputElement;
    expect(site.value).toBe('acme.com');
    await userEvent.clear(site);
    await userEvent.type(site, 'acme.io');
    expect(screen.getByRole('dialog').textContent).toContain('on acme.io? This uses a small AI call.');
    await userEvent.click(screen.getByRole('button', { name: 'Look it up' }));
    expect(await screen.findByText('No page on acme.io mentions an MCP server.')).toBeTruthy();
    expect(onFound).not.toHaveBeenCalled();
  });
});

describe('Discover', () => {
  it('offers the lookup only when no match is official, and shows its find first', async () => {
    let looked = false;
    const query = vi.fn(async (path: string) => {
      if (path === 'mcp.search')
        return { servers: looked ? [FOUND, THIRD_PARTY] : [THIRD_PARTY], nextCursor: null };
      return [];
    });
    const write = vi.fn(async () => {
      looked = true;
      return { service: 'Acme', domain: 'acme.com', server: FOUND, reason: null, pages: [] };
    });
    window.strukt = { query, write } as unknown as typeof window.strukt;
    useWorkspace.setState({ source: 'engine' } as never);
    render(<McpSections addOpen={false} onAddClose={() => {}} />);
    const discover = await screen.findByRole('region', { name: 'Discover' });
    await userEvent.type(within(discover).getByLabelText('Search MCP servers'), 'acme');
    expect(await within(discover).findByText('Runs through someone on GitHub, not acme')).toBeTruthy();
    await userEvent.click(
      await within(discover).findByRole('button', { name: 'Look it up on its website…' }),
    );
    const dialog = screen.getByRole('dialog');
    expect(dialog.textContent).toContain('Look up Acme’s official MCP server on acme.com?');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Look it up' }));
    await waitFor(() => expect(within(discover).getByText('Official')).toBeTruthy());
    // The find leads, with where Strukt checked it, and the offer is gone.
    const rows = [...discover.querySelectorAll('[class*="dr"] b')].map((b) => b.textContent);
    expect(rows[0]).toContain('Acme');
    expect(within(discover).getByText('acme.dev/docs/mcp')).toBeTruthy();
    expect(within(discover).queryByRole('button', { name: 'Look it up on its website…' })).toBeNull();
    expect(document.body.textContent).not.toContain('undefined');
  });
});

describe('labels', () => {
  it('reads the same on every screen', () => {
    const { container } = render(
      <>
        <OfficialBadge service="Resend" />
        <OriginLabel
          origin={{
            official: false,
            service: 'Resend',
            publisher: 'MCP Armory',
            gateway: true,
            basis: 'registry',
          }}
        />
        <OriginLabel
          origin={{
            official: false,
            service: null,
            publisher: 'usefulapi.io',
            gateway: false,
            basis: 'registry',
          }}
        />
        <OriginLabel origin={null} />
      </>,
    );
    expect(container.textContent).toBe(
      'OfficialRuns through MCP Armory, not ResendPublished by usefulapi.io',
    );
  });
});
