/**
 * The fallback-state matrix in jsdom: each way a source can fail draws its widget
 * with what's wrong and one fix, never a blank widget, `undefined` or the raw error. The rows
 * come from `sourceProblem`, the same reading the engine gives each widget.
 */
import { render, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
  parseDashboardSpec,
  sourceProblem,
  type DashboardWidget,
  type WidgetResult,
} from '@strukt/shared/browser';
import { DashboardGrid } from '@strukt/ui-kit';
import { describe, expect, it, vi } from 'vitest';

const NOW = Date.UTC(2026, 10, 8, 12);
const stat = (id: string, y: number) => ({
  id,
  type: 'stat',
  x: 0,
  y,
  w: 4,
  h: 1,
  data: { source: 'mail', reduce: 'count' },
  props: { label: `Emails, ${id}` },
});

/** Each state: the source's state, its raw error, and the words and fix the widget must show. */
const MATRIX: {
  name: string;
  state: string;
  raw: string | null;
  reason: string;
  fix: string;
  lastRows?: boolean;
}[] = [
  {
    name: 'not connected',
    state: 'needs_server',
    raw: null,
    reason: 'Connect Resend to view this dashboard.',
    fix: 'Connect Resend',
  },
  {
    name: 'auth expired',
    state: 'error',
    raw: 'Token expired. Sign in again (oauth refresh_token rejected)',
    reason: 'Resend’s sign-in expired.',
    fix: 'Sign in again',
  },
  {
    name: 'permission missing',
    state: 'error',
    raw: '403 Forbidden: missing scope emails:read',
    reason: 'Resend’s sign-in can’t read this. It needs more access.',
    fix: 'Check its access',
  },
  {
    name: 'invalid credentials',
    state: 'error',
    raw: 'list-emails said: {"statusCode":401,"message":"API key is invalid"}',
    reason: 'Resend turned down its key or token.',
    fix: 'Replace the key',
  },
  {
    name: 'service unavailable',
    state: 'error',
    raw: 'fetch failed: 503 Service Unavailable <html>…</html>',
    reason: 'Resend isn’t answering.',
    fix: 'Try again',
    lastRows: true,
  },
  {
    name: 'timeout',
    state: 'error',
    raw: 'Resend didn’t answer in 30 s.',
    reason: 'Resend took too long to answer.',
    fix: 'Try again',
  },
  {
    name: 'invalid response',
    state: 'error',
    raw: "list-emails didn't return JSON.",
    reason: 'Resend answered in a shape this dashboard doesn’t read.',
    fix: 'Change with AI',
  },
  {
    name: 'rate limited',
    state: 'error',
    raw: '429 Too Many Requests',
    reason: 'Resend asked Strukt to slow down. It waits a few minutes.',
    fix: 'Tries again by itself',
  },
  {
    name: 'calls not confirmed',
    state: 'needs_approval',
    raw: null,
    reason: 'Confirm this dashboard’s calls before it refreshes.',
    fix: 'Review the calls',
  },
  {
    name: 'unknown failure',
    state: 'error',
    raw: 'TypeError: Cannot read properties of undefined (reading "data")',
    reason: 'Resend’s last refresh failed.',
    fix: 'Try again',
  },
];

const resultOf = (m: (typeof MATRIX)[number]): WidgetResult => {
  const problem = sourceProblem(m.state, m.raw, 'Resend')!;
  return {
    rows: m.lastRows ? [{ count: 7, value: 7 }] : [],
    ...(m.lastRows ? { updatedAt: NOW - 20 * 60_000, stale: true } : {}),
    error: problem.reason,
    problem,
  };
};

function draw(widgets: DashboardWidget[], results: Record<string, WidgetResult>) {
  const onFix = vi.fn();
  const view = render(<DashboardGrid widgets={widgets} results={results} now={NOW} onFix={onFix} />);
  return { ...view, onFix };
}

/** No widget is blank, no raw error or `undefined` shows. */
function expectClean(container: HTMLElement, raws: (string | null)[]) {
  const text = container.textContent ?? '';
  expect(text).not.toMatch(/undefined|NaN|null|\[object/);
  for (const raw of raws) if (raw) expect(text).not.toContain(raw);
  expect(text).not.toMatch(/\b(401|403|429|503)\b|ECONN|TypeError|said:|<html>/);
  for (const w of container.querySelectorAll('[data-widget]'))
    // Something besides its title: a value, a chart, or what's wrong.
    expect(w.textContent!.trim().length).toBeGreaterThan((w.getAttribute('aria-label') ?? '').length);
}

describe('fallback states', () => {
  for (const m of MATRIX)
    it(`${m.name}: says what’s wrong and names one fix`, async () => {
      const spec = parseDashboardSpec({
        version: 1,
        id: 'd',
        title: 'D',
        sources: { mail: { server: 'resend', tool: 'list-emails', read: { from: 'structured', path: '$' } } },
        widgets: [stat('emails', 0)],
      });
      const { container, onFix } = draw(spec.widgets, { emails: resultOf(m) });
      const w = container.querySelector('[data-widget="emails"]') as HTMLElement;
      expect(w.textContent).toContain(m.reason);
      if (m.lastRows) expect(w.textContent).toContain('Showing the last values.');
      const problem = sourceProblem(m.state, m.raw, 'Resend')!;
      const buttons = within(w).queryAllByRole('button');
      if (problem.fix === 'wait') {
        expect(buttons).toHaveLength(0);
        expect(w.textContent).toContain(m.fix);
      } else {
        expect(buttons.map((b) => b.textContent)).toEqual([m.fix]);
        await userEvent.click(buttons[0]!);
        expect(onFix).toHaveBeenCalledWith(problem.fix);
      }
      expectClean(container, [m.raw]);
    });

  it('no data: “No value yet” with why and Refresh, never a blank chart', async () => {
    const spec = parseDashboardSpec({
      version: 1,
      id: 'd',
      title: 'D',
      sources: { mail: { server: 'resend', tool: 'list-emails', read: { from: 'structured', path: '$' } } },
      widgets: [
        {
          id: 'per-day',
          type: 'line',
          x: 0,
          y: 0,
          w: 12,
          h: 2,
          data: { source: 'mail' },
          props: { label: 'Per day', x: 'day', series: [{ field: 'n', label: 'Emails' }] },
        },
      ],
    });
    const { container, onFix } = draw(spec.widgets, { 'per-day': { rows: [], updatedAt: NOW - 120_000 } });
    const w = container.querySelector('[data-widget="per-day"]') as HTMLElement;
    expect(w.dataset.state).toBe('empty');
    expect(w.textContent).toContain('Nothing in this range');
    expect(w.textContent).toContain('The last refresh, 2 min ago, gave no rows to show.');
    await userEvent.click(within(w).getByRole('button', { name: 'Refresh' }));
    expect(onFix).toHaveBeenCalledWith('refresh');
    expectClean(container, []);
  });

  it('partial failure: one source fails, the others draw', () => {
    const spec = parseDashboardSpec({
      version: 1,
      id: 'd',
      title: 'D',
      sources: { mail: { server: 'resend', tool: 'list-emails', read: { from: 'structured', path: '$' } } },
      widgets: [stat('a', 0), stat('b', 1), stat('c', 2)],
    });
    const failing = MATRIX.find((m) => m.name === 'service unavailable')!;
    const { container } = draw(spec.widgets, {
      a: { rows: [{ value: 4 }], updatedAt: NOW },
      b: { ...resultOf(failing), rows: [] },
      c: { rows: [{ value: 9 }], updatedAt: NOW },
    });
    const state = (id: string) =>
      (container.querySelector(`[data-widget="${id}"]`) as HTMLElement).dataset.state;
    expect([state('a'), state('b'), state('c')]).toEqual(['ok', 'error', 'ok']);
    expect(container.querySelector('[data-widget="a"]')!.textContent).toContain('4');
    expect(container.querySelector('[data-widget="b"]')!.textContent).toContain('Resend isn’t answering.');
    expectClean(container, [failing.raw]);
  });

  it('a widget without the app’s fixes names its fix as words', () => {
    const spec = parseDashboardSpec({
      version: 1,
      id: 'd',
      title: 'D',
      sources: { mail: { server: 'resend', tool: 'list-emails', read: { from: 'structured', path: '$' } } },
      widgets: [stat('a', 0)],
    });
    const { container } = render(
      <DashboardGrid widgets={spec.widgets} results={{ a: resultOf(MATRIX[1]!) }} now={NOW} />,
    );
    expect(within(container).queryAllByRole('button')).toHaveLength(0);
    expect(container.textContent).toContain('Sign in again');
  });
});
