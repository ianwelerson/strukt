/**
 * The range and filter bar in the dashboard's header (decision 13): each declared control with
 * your value, changing it saves your choice on this Mac and refreshes, and Reset to default puts
 * it back. Change with AI's card names a changed default. Nothing renders `undefined`.
 */
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { diffDashboards, parseDashboardSpec, type DashboardSpec } from '@strukt/shared/browser';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DashboardChangeCard } from '../src/home/DashboardCards';
import type { HomeAction } from '../src/home/types';
import { ChatStoreProvider, createChatStore } from '../src/home/useHome';
import { useDashboardFiles } from '../src/project/dashboards/useDashboardFiles';
import { ProjectDashboards } from '../src/project/slots';
import { useUi } from '../src/store';

const spec = (range = '7d'): DashboardSpec =>
  parseDashboardSpec({
    version: 1,
    id: 'email',
    title: 'Email',
    vars: { range, event: '' },
    controls: [
      { kind: 'range', var: 'range', options: ['24h', '7d', '30d'] },
      {
        kind: 'filter',
        var: 'event',
        label: 'Event',
        options: [
          { value: 'delivered', label: 'Delivered' },
          { value: 'bounced', label: 'Bounced' },
        ],
      },
    ],
    sources: {
      mail: {
        server: 'resend',
        tool: 'list-emails',
        args: { since: '{{now-var.range}}' },
        read: { from: 'structured', path: '$.data' },
      },
    },
    widgets: [
      {
        id: 'n',
        type: 'stat',
        x: 0,
        y: 0,
        w: 3,
        h: 1,
        data: { source: 'mail', filter: { last_event: '{{var.event}}' }, reduce: 'count' },
        props: { label: 'Emails' },
      },
    ],
  });

const original = window.strukt;
let values: Record<string, string>;
let write: ReturnType<typeof vi.fn>;

beforeEach(() => {
  values = { range: '7d', event: '' };
  useDashboardFiles.setState({ scope: null, files: null, error: null, opening: null });
  useUi.setState({ leaveGuard: null, route: { project: 'p1', tab: 'dashboards' } });
  const s = spec();
  const query = vi.fn(async (path: string) => {
    if (path === 'dashboards.files.list')
      return [{ id: 'email', path: 'dashboards/email.json', title: 'Email', spec: s }];
    if (path === 'mcp.forProject')
      return {
        servers: [
          {
            id: 'resend',
            displayName: 'Resend',
            transport: 'stdio',
            status: 'connected',
            error: null,
            env: [],
            enabled: true,
            off: false,
            repoState: 'ok',
            confirmedAt: 1,
          },
        ],
        pending: [],
      };
    if (path === 'mcp.tools') return [];
    if (path === 'dashboards.get')
      return {
        results: { n: { rows: [{ value: values.event ? 1 : 3 }], updatedAt: Date.now() } },
        sources: [],
        offline: false,
        updatedAt: Date.now(),
        controls: s.controls!.map((control) => ({
          control,
          value: values[control.var],
          default: String(s.vars[control.var]),
        })),
      };
    throw new Error(`unexpected ${path}`);
  });
  write = vi.fn(async (path: string, input: { vars?: Record<string, string | null> }) => {
    if (path === 'dashboards.setView') {
      for (const [k, v] of Object.entries(input.vars ?? {})) values[k] = v ?? String(s.vars[k]);
      return {};
    }
    if (path === 'dashboards.refresh') return {};
    throw new Error(`unexpected ${path}`);
  });
  window.strukt = { ...original!, query: query as never, write: write as never };
});
afterEach(() => {
  window.strukt = original;
});

describe('the range and filter bar', () => {
  it('shows each control with your value, keeps your choice on this Mac and refreshes', async () => {
    render(<ProjectDashboards projectId="p1" />);
    const bar = await screen.findByRole('group', { name: 'Range and filters' });
    expect(within(bar).getByText('Range')).toBeTruthy();
    expect(within(bar).getByText('Event')).toBeTruthy();
    const range = within(bar).getByRole('radiogroup', { name: 'Range' });
    expect(
      within(range)
        .getAllByRole('radio')
        .map((r) => r.textContent),
    ).toEqual(['24 hours', '7 days', '30 days']);
    expect(within(range).getByRole('radio', { name: '7 days' }).getAttribute('aria-checked')).toBe('true');
    expect(within(bar).queryByRole('button', { name: 'Reset to default' })).toBeNull();

    await userEvent.click(within(range).getByRole('radio', { name: '24 hours' }));
    await waitFor(() =>
      expect(write).toHaveBeenCalledWith('dashboards.setView', {
        projectId: 'p1',
        dashboardId: 'email',
        vars: { range: '24h' },
      }),
    );
    expect(write).toHaveBeenCalledWith('dashboards.refresh', { projectId: 'p1', dashboardId: 'email' });
    await waitFor(() =>
      expect(within(range).getByRole('radio', { name: '24 hours' }).getAttribute('aria-checked')).toBe(
        'true',
      ),
    );
    await userEvent.click(within(bar).getByRole('button', { name: 'Reset to default' }));
    await waitFor(() =>
      expect(write).toHaveBeenLastCalledWith('dashboards.refresh', { projectId: 'p1', dashboardId: 'email' }),
    );
    expect(write).toHaveBeenCalledWith('dashboards.setView', {
      projectId: 'p1',
      dashboardId: 'email',
      vars: { range: null },
    });
    await waitFor(() => expect(within(bar).queryByRole('button', { name: 'Reset to default' })).toBeNull());
    expect(document.body.textContent).not.toMatch(/undefined|NaN/);
  });
});

describe('Change with AI on the bar', () => {
  it('“the last 24 hours” shows as a change of the range default only', () => {
    const before = spec('7d');
    const after = spec('24h');
    const preview = {
      projectId: 'p1',
      spec: after,
      before,
      dashboardId: 'email',
      diff: diffDashboards(before, after),
      calls: [],
      results: {},
      callsPerHour: 12,
      sampledAt: 1,
    };
    const action: HomeAction = {
      id: 'ha_1',
      chapterId: 'c1',
      kind: 'call',
      path: 'dashboardBuilder.change',
      title: 'Change',
      input: {},
      found: { preview } as never,
      status: 'pending',
      result: null,
      error: null,
      createdAt: 1,
      decidedAt: null,
    };
    window.strukt = { write: vi.fn(), query: vi.fn() } as unknown as typeof window.strukt;
    const { container } = render(
      <ChatStoreProvider store={createChatStore('p1')}>
        <DashboardChangeCard action={action} />
      </ChatStoreProvider>,
    );
    const row = container.querySelector('[data-var-row="range"]')!;
    expect(row.textContent).toContain('~ Range');
    expect(row.textContent).toContain('24 hours');
    expect(row.textContent).toContain('was 7 days, the default everyone gets');
    expect(container.querySelectorAll('[data-widget-row]')).toHaveLength(0);
    expect(container.textContent).not.toMatch(/undefined|NaN/);
  });
});
