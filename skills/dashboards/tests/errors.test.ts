// Each connector error code gives its words and fix, drops or keeps the data as the table says,
// and when every source fails the same way the page says it once, in one banner.
import { describe, expect, it } from 'vitest';
import { failureOf } from '../src/page/problems';
import { createLive, type PageData } from '../src/page/live';
import { acmeSpec, callAcme, fakeMcp, loadPage, parseSpec, stamp } from './helpers';

const TABLE: [code: string, words: RegExp, drop: boolean, fix: string][] = [
  ['needs_reauth', /^Reconnect Linear in claude\.ai Settings, Connectors\.$/, true, 'refresh'],
  ['server_not_connected', /^Add Linear in claude\.ai Settings, Connectors\.$/, true, 'refresh'],
  ['selection_required', /^Choose which Linear connection this page reads\.$/, true, 'review-calls'],
  ['not_in_manifest', /^Linear is turned off for this page\.$/, true, 'review-calls'],
  ['approval_required', /^Allow this page to read Linear\.$/, true, 'review-call'],
  ['blocked_by_policy', /^Your organization doesn’t allow this Linear tool here\.$/, true, 'wait'],
  ['server_unavailable', /^Linear didn’t answer\.$/, false, 'wait'],
  ['rate_limited', /^Linear asked to slow down\.$/, false, 'wait'],
  ['tool_error', /^Team not found$/, false, 'refresh'],
];

describe('connector errors', () => {
  for (const [code, words, drop, fix] of TABLE)
    it(`${code}: its words, its fix, ${drop ? 'drops' : 'keeps'} the data`, () => {
      const f = failureOf({ code, message: 'Team not found\nat line 2' }, 'Linear');
      expect(f.problem.reason).toMatch(words);
      expect(f.problem.fix).toBe(fix);
      expect(f.drop).toBe(drop);
    });

  it('names a local server for the desktop app', () => {
    expect(failureOf({ code: 'server_not_connected', message: '' }, 'host:acme-ops').problem.reason).toBe(
      'acme-ops (on this computer) runs only in the Claude desktop app. Open this page there.',
    );
  });

  it('drops rows on an access error, keeps them when the connector is only down', async () => {
    const spec = parseSpec(acmeSpec('sales'));
    const [metrics] = await callAcme([{ tool: 'daily_metrics', args: { days: 14 } }]);
    let answer: unknown = metrics;
    const fake = fakeMcp(() => answer as never);
    const snaps: ReturnType<ReturnType<typeof createLive>['snapshot']>[] = [];
    const data: PageData = { spec, connectors: { 'acme-ops': 'Acme Ops' }, build: stamp };
    const live = createLive({
      data,
      mcp: fake.mcp,
      vars: {},
      runPattern: async () => ({ ok: false, error: 'x' }),
      onChange: (s) => snaps.push(s),
      timers: { setInterval: () => 0, clearInterval: () => undefined, setTimeout: () => 0 },
    });
    await live.start();
    await new Promise((r) => setTimeout(r, 10));
    expect(live.snapshot().sources.metrics!.rows!.length).toBe(14);
    answer = { code: 'server_unavailable', message: 'down' };
    await fake.push();
    expect(live.snapshot().sources.metrics!.rows!.length).toBe(14);
    expect(live.snapshot().sources.metrics!.problem!.reason).toBe('Acme Ops didn’t answer.');
    answer = { code: 'needs_reauth', message: 'expired' };
    await fake.push();
    expect(live.snapshot().sources.metrics!.rows).toBeNull();
    live.stop();
  });

  it('retries a connector that is down once, after a wait', async () => {
    const spec = parseSpec(acmeSpec('sales'));
    const fake = fakeMcp(() => ({ code: 'server_unavailable', message: 'down', retryable: true }));
    const waits: number[] = [];
    const live = createLive({
      data: { spec, connectors: { 'acme-ops': 'Acme Ops' }, build: stamp },
      mcp: fake.mcp,
      vars: {},
      runPattern: async () => ({ ok: false, error: 'x' }),
      onChange: () => undefined,
      random: () => 0.5,
      timers: {
        setInterval: () => 0,
        clearInterval: () => undefined,
        setTimeout: (fn, ms) => {
          waits.push(ms);
          fn();
          return 0;
        },
      },
    });
    await live.start();
    await new Promise((r) => setTimeout(r, 20));
    expect(waits).toEqual([3500]);
    expect(fake.calls).toHaveLength(1);
    live.stop();
  });

  it('says a shared failure once, in a banner, and not on every widget', async () => {
    const page = await loadPage(acmeSpec('ops'), {
      mcp: fakeMcp(() => ({ code: 'not_in_manifest', message: 'off' })).mcp,
    });
    const alerts = [...page.doc.querySelectorAll('[role="alert"]')];
    expect(alerts).toHaveLength(1);
    expect(alerts[0]!.textContent).toContain('Acme Ops is turned off for this page.');
    expect(page.text().split('Acme Ops is turned off').length - 1).toBe(1);
  });

  it('shows a failure on the widgets it affects when the other sources work', async () => {
    const [deploys] = await callAcme([{ tool: 'list_deploys' }]);
    const page = await loadPage(acmeSpec('ops'), {
      mcp: fakeMcp((tool) =>
        tool === 'list_deploys' ? deploys! : { code: 'tool_error', message: 'Quota reached' },
      ).mcp,
    });
    expect(page.doc.querySelectorAll('[role="alert"]')).toHaveLength(0);
    expect(page.doc.querySelector('[data-widget="deploys"]')!.getAttribute('data-state')).toBe('ok');
    expect(page.doc.querySelector('[data-widget="services"]')!.textContent).toContain('Quota reached');
  });
});
