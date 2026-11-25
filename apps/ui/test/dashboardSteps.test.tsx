/**
 * The builder's cards in jsdom: option cards name their widgets,
 * fields and call with what each shows and why, and the plan card lists each call's sampled
 * fields with their types. Nothing renders `undefined`.
 */
import { parseDashboardSpec, type DashboardPlanPreview } from '@strukt/shared/browser';
import { render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DashboardPlanCard } from '../src/home/DashboardCards';
import { ChoiceCard } from '../src/home/SetupCards';
import type { HomeAction } from '../src/home/types';
import { ChatStoreProvider, createChatStore } from '../src/home/useHome';

const original = window.strukt;
afterEach(() => {
  window.strukt = original;
});

const action = (over: Partial<HomeAction>): HomeAction => ({
  id: 'ha_1',
  chapterId: 'c1',
  kind: 'choose',
  path: null,
  title: 'Which?',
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
  window.strukt = {
    write: vi.fn(async () => ({})),
    query: vi.fn(async () => ({})),
  } as unknown as typeof window.strukt;
  const store = createChatStore('p1');
  return render(<ChatStoreProvider store={store}>{node}</ChatStoreProvider>);
}

describe('the builder’s cards', () => {
  it('each option card names what it shows, why, its widgets, fields and call', () => {
    const { container } = mount(
      <ChoiceCard
        action={action({
          found: {
            question: 'Which dashboards?',
            style: 'cards',
            multiple: true,
            options: [
              {
                id: 'email',
                title: 'Email health',
                detail: 'Sent, delivered and failed per day.',
                why: 'The sample has daily counts for 14 days.',
                widgets: ['stat', 'line'],
                fields: ['date', 'sent', 'delivered', 'failed'],
                tools: ['resend/get-email-metrics'],
              },
              {
                id: 'latest',
                title: 'Latest emails',
                detail: 'The last emails with their status.',
                why: 'Shows which emails bounce as they happen.',
                widgets: ['list'],
                fields: ['subject', 'last_event'],
                tools: ['resend/list-emails'],
              },
            ],
          } as never,
        })}
      />,
    );
    const card = screen.getByRole('button', { name: /Email health/ });
    const c = within(card);
    expect(c.getByText('Sent, delivered and failed per day.')).toBeTruthy();
    expect(c.getByText('The sample has daily counts for 14 days.')).toBeTruthy();
    expect(c.getByText('stat, line of')).toBeTruthy();
    for (const f of ['date', 'sent', 'delivered', 'failed']) expect(c.getByText(f)).toBeTruthy();
    expect(c.getByText('resend/get-email-metrics')).toBeTruthy();
    expect(container.textContent).not.toMatch(/undefined|NaN/);
  });

  it('the plan card lists each call’s sampled fields with their types', () => {
    const spec = parseDashboardSpec({
      version: 1,
      id: 'email-health',
      title: 'Email health',
      sources: {
        metrics: {
          server: 'resend',
          tool: 'get-email-metrics',
          read: { from: 'structured', path: '$.data' },
        },
      },
      widgets: [
        {
          id: 'sent',
          type: 'stat',
          x: 0,
          y: 0,
          w: 3,
          h: 1,
          data: { source: 'metrics', reduce: { op: 'sum', field: 'sent' } },
          props: { label: 'Sent' },
        },
      ],
    });
    const preview: DashboardPlanPreview = {
      projectId: 'p1',
      spec,
      calls: [
        {
          id: 'metrics',
          server: 'resend',
          tool: 'get-email-metrics',
          resource: null,
          args: {},
          read: { from: 'structured', path: '$.data' },
          link: null,
          intervalMs: 300_000,
          callsPerHour: 12,
          rows: [{ date: '2026-11-01', sent: 10 }],
          total: 14,
          fields: [
            { path: 'date', type: 'time', rows: 14 },
            { path: 'sent', type: 'number', rows: 14 },
          ],
        },
      ],
      results: { sent: { rows: [{ value: 10 }], updatedAt: 1 } },
      callsPerHour: 12,
      sampledAt: 1,
    };
    const { container } = mount(
      <DashboardPlanCard
        action={action({ kind: 'call', path: 'dashboardBuilder.build', found: { preview } as never })}
      />,
    );
    const fields = screen.getByLabelText('Fields of get-email-metrics');
    expect([...fields.children].map((c) => c.textContent)).toEqual(['date time', 'sent number']);
    expect(screen.getByRole('button', { name: 'Build it' })).toBeTruthy();
    expect(container.textContent).not.toMatch(/undefined|NaN/);
  });
});
