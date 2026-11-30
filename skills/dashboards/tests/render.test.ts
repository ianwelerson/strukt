// The published page in jsdom with a fake connector answering from the acme-ops mock: every
// widget draws, nothing reads "undefined" or "NaN", links are https only, and it follows the theme.
import { describe, expect, it } from 'vitest';
import { acmeSpec, callAcme, fakeMcp, loadPage } from './helpers';

async function acmeAnswers() {
  const tools = [
    'list_deploys',
    'service_status',
    'list_incidents',
    'daily_metrics',
    'error_budget',
    'support_queue',
  ];
  const results = await callAcme(
    tools.map((tool) => ({ tool, args: tool === 'daily_metrics' ? { days: 14 } : {} })),
  );
  return Object.fromEntries(tools.map((t, i) => [t, results[i]!]));
}

describe('a published dashboard', () => {
  for (const id of ['ops', 'sales'] as const)
    it(`draws every widget of ${id}.json from live results`, async () => {
      const answers = await acmeAnswers();
      const fake = fakeMcp((tool) => answers[tool]!);
      const page = await loadPage(acmeSpec(id), { mcp: fake.mcp });
      const widgets = [...page.doc.querySelectorAll('[data-widget]')].filter(
        (w) => w.getAttribute('data-kind') !== 'section',
      );
      expect(widgets.length).toBeGreaterThan(3);
      for (const w of widgets)
        expect(w.getAttribute('data-state'), w.getAttribute('data-widget')!).toBe('ok');
      const text = page.text();
      expect(text).not.toMatch(/undefined|NaN|\[object Object\]/);
      expect(text).toMatch(/Updated just now, every (minute|5 min)/);
      for (const a of page.doc.querySelectorAll('a[href]'))
        expect(a.getAttribute('href')).toMatch(/^https:\/\//);
      // One watch per source, on the connector the skill mapped, with the spec's arguments.
      expect(fake.watches.map((w) => w.server)).toEqual(
        Object.keys((acmeSpec(id) as { sources: object }).sources).map(() => 'Acme Ops'),
      );
    });

  it('says where to open it outside Claude, and calls nothing', async () => {
    const page = await loadPage(acmeSpec('ops'), null);
    expect(page.text()).toContain('Open this page in Claude, signed in, to read your connectors.');
    expect(page.text()).toContain('Not connected');
    expect(page.doc.querySelectorAll('[data-state="ok"]').length).toBe(0);
  });

  it('follows the viewer’s light setting with the kit’s palette', async () => {
    const dark = await loadPage(acmeSpec('sales'), null);
    expect(dark.doc.documentElement.dataset.theme).toBe('dark');
    const light = await loadPage(acmeSpec('sales'), null, { light: true });
    expect(light.doc.documentElement.dataset.theme).toBe('light');
    expect(light.doc.documentElement.style.getPropertyValue('--bg')).not.toBe(
      dark.doc.documentElement.style.getPropertyValue('--bg'),
    );
  });

  it('offers Install as app only where the desktop app can install it', async () => {
    const answers = await acmeAnswers();
    let asked = 0;
    const desktop = { install: { state: async () => 'available', request: async () => void asked++ } };
    const page = await loadPage(acmeSpec('sales'), { mcp: fakeMcp((t) => answers[t]!).mcp, desktop });
    const button = [...page.doc.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Install as app'),
    );
    expect(button).toBeTruthy();
    button!.click();
    await page.settle();
    expect(asked).toBe(1);
    const elsewhere = await loadPage(acmeSpec('sales'), {
      mcp: fakeMcp((t) => answers[t]!).mcp,
      desktop: { install: { state: async () => 'unavailable', request: async () => undefined } },
    });
    expect(elsewhere.text()).not.toContain('Install as app');
  });

  it('keeps the viewer’s range choice and calls again with it', async () => {
    const spec = {
      version: 1,
      id: 'ranged',
      title: 'Ranged',
      vars: { range: '7d' },
      controls: [{ kind: 'range', var: 'range', options: ['24h', '7d'] }],
      sources: {
        m: {
          server: 'acme-ops',
          tool: 'daily_metrics',
          args: { since: '{{now-var.range}}' },
          read: { from: 'structured', path: '$.rows' },
        },
      },
      widgets: [
        {
          id: 'n',
          type: 'stat',
          x: 0,
          y: 0,
          w: 3,
          h: 2,
          data: { source: 'm', reduce: 'count' },
          props: { label: 'Days' },
        },
      ],
    };
    const answers = await acmeAnswers();
    const fake = fakeMcp((t) => answers[t]!);
    const page = await loadPage(spec, { mcp: fake.mcp });
    expect(fake.watches).toHaveLength(1);
    const option = [...page.doc.querySelectorAll('button, [role="radio"]')].find(
      (b) => b.textContent === '24 hours',
    ) as HTMLElement;
    option.click();
    await page.settle();
    expect(fake.watches).toHaveLength(2);
    expect(fake.watches[0]!.stopped).toBe(true);
    expect(page.dom.window.localStorage.getItem('strukt-dashboard:ranged:vars')).toBe('{"range":"24h"}');
  });
});

describe('before the first answer', () => {
  it('says each widget waits for the first refresh', async () => {
    const page = await loadPage(acmeSpec('sales'), { mcp: fakeMcp(() => new Promise(() => undefined)).mcp });
    expect(page.text()).toContain('Waiting for the first refresh');
    expect(page.text()).not.toContain('gave no rows');
  });
});
