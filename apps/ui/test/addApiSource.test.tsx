/**
 * Add an API source (ADR 0028, brief 6.1 and 6.2): every field of the request, three secrets at
 * once in the Keychain fields, the exact request shown before anything runs, and What it returns
 * from one sample, or why there is nothing to chart. No `undefined` anywhere in what it draws.
 */
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AddApiSource } from '../src/mcp/AddApiSource';

const original = window.strukt;
afterEach(() => {
  window.strukt = original;
});

const DISCOVERY = {
  id: 'analytics',
  displayName: 'Analytics',
  rowsAt: '$.data.days',
  total: 2,
  fields: [
    { path: 'day', type: 'time', rows: 2 },
    { path: 'sent', type: 'number', rows: 2 },
    { path: 'status', type: 'string', rows: 2, values: ['ok'] },
  ],
  rows: [],
  metrics: ['sent'],
  dimensions: ['day', 'status'],
  nothing: null,
  more: false,
};

function bridge(discovery: unknown = DISCOVERY, status = 'connected') {
  const write = vi.fn(async () => ({
    id: 'analytics',
    status,
    error:
      status === 'connected'
        ? null
        : 'Analytics answered 401: it turned the key down. Paste a new one in its settings.',
    transport: 'api',
  }));
  const query = vi.fn(async (path: string) => {
    if (path === 'mcp.preview')
      return {
        id: 'analytics',
        displayName: 'Analytics',
        transport: 'api',
        command: 'GET https://api.example.com/v1/stats?range=7d&signature=<secret>',
        env: [
          { name: 'X-Team', value: 'web', secret: false },
          { name: 'Authorization', value: null, secret: true },
          { name: 'X-Workspace-Key', value: null, secret: true },
          { name: 'signature', value: null, secret: true },
        ],
        runs: 'Calls api.example.com from Strukt with a bearer token. Only public addresses, at most 30 s a call.',
        warnings: [],
        taken: false,
      };
    if (path === 'mcp.discover') return discovery;
    return null;
  });
  window.strukt = { write, query } as unknown as typeof window.strukt;
  return { write, query };
}

async function fill() {
  await userEvent.type(screen.getByLabelText('Name'), 'Analytics');
  await userEvent.type(screen.getByLabelText('Address'), 'https://api.example.com/v1/stats');
  await userEvent.click(screen.getByRole('radio', { name: 'Bearer token' }));
  await userEvent.click(screen.getByRole('switch', { name: 'Add custom headers' }));
  await userEvent.type(screen.getByLabelText('header 1 key'), 'X-Team');
  await userEvent.type(screen.getByLabelText('header 1 value'), 'web');
  await userEvent.type(screen.getByLabelText('header 2 key'), 'X-Workspace-Key');
  await userEvent.click(screen.getByRole('switch', { name: 'header 2 is secret' }));
  await userEvent.click(screen.getByRole('switch', { name: 'Add query parameters' }));
  await userEvent.type(screen.getByLabelText('query parameter 1 key'), 'range');
  await userEvent.type(screen.getByLabelText('query parameter 1 value'), '7d');
  await userEvent.type(screen.getByLabelText('query parameter 2 key'), 'signature');
  await userEvent.click(screen.getByRole('switch', { name: 'query parameter 2 is secret' }));
}

describe('AddApiSource', () => {
  it('builds the request, asks for three secrets, adds it to the project and shows what it returns', async () => {
    const { write, query } = bridge();
    const done = vi.fn();
    const { container } = render(
      <AddApiSource projectId="p1" projectName="web" onClose={() => {}} onDone={done} />,
    );
    await fill();
    await userEvent.click(screen.getByRole('switch', { name: 'Timeout, pages and refresh' }));
    const timeout = screen.getByLabelText('Timeout in seconds');
    await userEvent.clear(timeout);
    await userEvent.type(timeout, '20');
    await userEvent.click(screen.getByRole('button', { name: 'Review…' }));
    expect(
      await screen.findByText('GET https://api.example.com/v1/stats?range=7d&signature=<secret>'),
    ).toBeTruthy();
    expect(write).not.toHaveBeenCalled();
    const config = {
      transport: 'api',
      url: 'https://api.example.com/v1/stats',
      method: 'GET',
      auth: { type: 'bearer' },
      headers: { 'X-Team': 'web' },
      secretHeaders: ['X-Workspace-Key'],
      query: { range: '7d' },
      secretQuery: ['signature'],
      timeoutMs: 20_000,
      pagination: { style: 'none' },
    };
    expect(query).toHaveBeenCalledWith('mcp.preview', { displayName: 'Analytics', config });
    await userEvent.type(screen.getByLabelText('Authorization'), 'tok_aaaa1111');
    await userEvent.type(screen.getByLabelText('X-Workspace-Key'), 'wsk_bbbb2222');
    await userEvent.type(screen.getByLabelText('signature'), 'sig_cccc3333');
    // The repo only names them.
    expect(
      screen.getAllByText("Kept in your Keychain. The repo only names it. It isn't a project variable."),
    ).toHaveLength(3);
    await userEvent.click(screen.getByRole('button', { name: 'Connect' }));
    await waitFor(() =>
      expect(write).toHaveBeenCalledWith('mcp.add', {
        displayName: 'Analytics',
        id: 'analytics',
        source: 'manual',
        config,
        secrets: {
          Authorization: 'tok_aaaa1111',
          'X-Workspace-Key': 'wsk_bbbb2222',
          signature: 'sig_cccc3333',
        },
        confirmed: true,
        projectId: 'p1',
      }),
    );
    // What it returns, from one sample.
    expect(await screen.findByText('Analytics is added')).toBeTruthy();
    expect(query).toHaveBeenCalledWith('mcp.discover', { id: 'analytics', projectId: 'p1' });
    expect(screen.getByRole('table', { name: 'Fields' }).textContent).toContain('daytime');
    expect(screen.getByText(/Numbers to chart: sent/)).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/undefined|NaN|\[object/);
    expect(container.textContent).not.toContain('tok_aaaa1111');
    await userEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(done).toHaveBeenCalled();
  });

  it('says why there is nothing to chart, and never samples a POST', async () => {
    bridge({
      ...DISCOVERY,
      rowsAt: null,
      fields: [],
      metrics: [],
      total: 0,
      nothing: "Nothing to chart: it didn't return JSON. Strukt reads JSON from API sources.",
    });
    render(<AddApiSource onClose={() => {}} onDone={() => {}} />);
    await userEvent.type(screen.getByLabelText('Name'), 'Status');
    await userEvent.type(screen.getByLabelText('Address'), 'https://status.example.com/');
    await userEvent.click(screen.getByRole('radio', { name: 'None' }));
    await userEvent.click(screen.getByRole('button', { name: 'Review…' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Connect' }));
    expect(await screen.findByText(/didn't return JSON/)).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/undefined/);
  });

  it('takes a JSON body for a POST, says it asks first, and refuses broken JSON', async () => {
    const { write, query } = bridge();
    render(<AddApiSource onClose={() => {}} onDone={() => {}} />);
    await userEvent.type(screen.getByLabelText('Name'), 'Search');
    await userEvent.type(screen.getByLabelText('Address'), 'https://api.example.com/v1/search');
    await userEvent.click(screen.getByRole('radio', { name: 'POST' }));
    expect(
      screen.getByText(/POST can change things, so dashboards call it only after you allow/),
    ).toBeTruthy();
    await userEvent.click(screen.getByRole('radio', { name: 'Header' }));
    const body = screen.getByLabelText('Body');
    await userEvent.type(body, '{{ "q": 1');
    expect(screen.getByText('This isn’t valid JSON.')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Review…' }) as HTMLButtonElement).disabled).toBe(true);
    await userEvent.type(body, '}');
    await userEvent.click(screen.getByRole('button', { name: 'Review…' }));
    await waitFor(() =>
      expect(query).toHaveBeenCalledWith(
        'mcp.preview',
        expect.objectContaining({
          config: expect.objectContaining({
            method: 'POST',
            auth: { type: 'header', name: 'X-API-Key' },
            body: { q: 1 },
          }),
        }),
      ),
    );
    await userEvent.click(await screen.findByRole('button', { name: 'Connect' }));
    await waitFor(() => expect(write).toHaveBeenCalled());
    expect(query).not.toHaveBeenCalledWith('mcp.discover', expect.anything());
    expect(await screen.findByText(/so Strukt didn't call it/)).toBeTruthy();
  });

  it('shows the reason when the key is turned down', async () => {
    bridge(DISCOVERY, 'needs_auth');
    render(<AddApiSource onClose={() => {}} onDone={() => {}} />);
    await userEvent.type(screen.getByLabelText('Name'), 'Analytics');
    await userEvent.type(screen.getByLabelText('Address'), 'https://api.example.com/v1/stats');
    await userEvent.click(screen.getByRole('button', { name: 'Review…' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Connect' }));
    expect(await screen.findByText(/turned the key down/)).toBeTruthy();
  });
});
