import { describe, expect, it } from 'vitest';
import {
  DashboardSpecSchema,
  WIDGET_CATALOG,
  WIDGET_KINDS,
  WIDGET_PROPS,
  WidgetSchema,
  isSecretName,
  linkHost,
  parseDashboardSpec,
  refreshMs,
  safeLink,
  safeParseDashboardSpec,
  widgetCatalogForAgent,
  type DashboardSpecInput,
} from './index';

const base = (over: Partial<DashboardSpecInput> = {}): DashboardSpecInput => ({
  version: 1,
  id: 'deploys',
  title: 'Deploys',
  vars: { project: 'web' },
  sources: {
    web: {
      server: 'deploy-host',
      tool: 'list_deployments',
      args: { projectId: '{{var.project}}', since: '{{now-7d}}', limit: 100 },
      read: { from: 'structured', path: '$.deployments[*]' },
      fields: { at: 'createdAt' },
      link: 'inspectorUrl',
    },
  },
  widgets: [
    {
      id: 'fails',
      type: 'stat',
      x: 0,
      y: 0,
      w: 3,
      h: 1,
      data: { source: 'web', filter: { state: 'ERROR' }, reduce: 'count' },
      props: { label: 'Failed deploys, 7 days', good: 'low' },
    },
  ],
  ...over,
});

const messages = (value: unknown) => {
  const r = safeParseDashboardSpec(value);
  return r.success ? [] : r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`);
};

describe('dashboard spec', () => {
  it('accepts a spec and fills in defaults', () => {
    const spec = parseDashboardSpec(base());
    expect(spec.refresh).toBe('5m');
    expect(spec.columns).toBe(12);
    const stat = spec.widgets[0]!;
    expect(stat.type === 'stat' && stat.props.value).toBe('value');
    expect(stat.type === 'stat' && stat.props.format).toBe('number');
  });

  it('round-trips through JSON as a committable file', () => {
    const spec = parseDashboardSpec(base());
    expect(parseDashboardSpec(JSON.parse(JSON.stringify(spec)))).toEqual(spec);
  });

  it('rejects other versions and unknown keys (no fetched data in a spec)', () => {
    expect(messages({ ...base(), version: 2 })).not.toEqual([]);
    expect(messages({ ...base(), rows: [{ a: 1 }] })).not.toEqual([]);
    const w = base().widgets[0]!;
    expect(messages(base({ widgets: [{ ...w, rows: [{ value: 3 }] } as never] }))).not.toEqual([]);
  });

  it('rejects a widget kind outside the library', () => {
    const w = base().widgets[0]!;
    expect(messages(base({ widgets: [{ ...w, type: 'iframe' } as never] }))).not.toEqual([]);
  });

  it('checks the grid: inside 12 columns, no overlaps, unique ids', () => {
    const w = base().widgets[0]!;
    expect(messages(base({ widgets: [{ ...w, x: 10, w: 3 }] }))[0]).toMatch(/column 12/);
    expect(messages(base({ widgets: [w, { ...w, id: 'other', x: 2 }] }))[0]).toMatch(/Overlaps fails/);
    expect(messages(base({ widgets: [w, { ...w, x: 6 }] }))[0]).toMatch(/Two widgets/);
    expect(messages(base({ widgets: [w, { ...w, id: 'other', x: 3 }] }))).toEqual([]);
  });

  it('checks sources and vars a widget refers to', () => {
    const w = base().widgets[0]!;
    expect(
      messages(base({ widgets: [{ ...w, data: { source: 'nope', reduce: 'count' } } as never] }))[0],
    ).toMatch(/No source named nope/);
    expect(messages(base({ vars: {} }))[0]).toMatch(/No var named project/);
  });

  it('allows only the fixed templates in arguments', () => {
    const src = base().sources!.web!;
    for (const bad of ['{{process.env.HOME}}', '{{now-7y}}', '{{var.a}}{{', 'x}}'])
      expect(messages(base({ vars: { a: 1 }, sources: { web: { ...src, args: { q: bad } } } }))).not.toEqual(
        [],
      );
    for (const good of ['{{now}}', '{{ now+1h }}', '{{env.Main.url}}/health'])
      expect(messages(base({ sources: { web: { ...src, args: { q: good } } } }))).toEqual([]);
  });

  it('refuses secrets in arguments and vars', () => {
    const src = base().sources!.web!;
    expect(messages(base({ sources: { web: { ...src, args: { apiKey: 'x' } } } }))[0]).toMatch(
      /Secrets never/,
    );
    expect(
      messages(base({ sources: { web: { ...src, args: { headers: { Authorization: 'x' } } } } })),
    ).not.toEqual([]);
    expect(
      messages(base({ sources: { web: { ...src, args: { q: 'ghp_abcdefghijklmnopqrstuvwxyz0123' } } } })),
    ).not.toEqual([]);
    expect(messages(base({ vars: { project: 'web', token: 'abc' } }))).not.toEqual([]);
    expect(isSecretName('access_token')).toBe(true);
    expect(isSecretName('password')).toBe(true);
    expect(isSecretName('sortKey')).toBe(false);
    expect(isSecretName('projectId')).toBe(false);
  });

  it('needs exactly one of tool or resource, and a safe reading rule', () => {
    const src = base().sources!.web!;
    expect(messages(base({ sources: { web: { ...src, resource: 'res://x' } } }))[0]).toMatch(
      /tool or a resource/,
    );
    const pattern = (p: string) =>
      messages(base({ sources: { web: { ...src, read: { from: 'text-pattern', pattern: p } } } }));
    expect(pattern('^- (?<metric>\\w+): (?<value>[\\d.]+)$')).toEqual([]);
    expect(pattern('(?<a>x)\\1')[0]).toMatch(/backreferences/);
    expect(pattern('(?=x)(?<a>y)')[0]).toMatch(/lookarounds/);
    expect(pattern('(x')).not.toEqual([]);
    expect(
      messages(base({ sources: { web: { ...src, read: { from: 'structured', path: '$..x[?(@.a)]' } } } })),
    ).not.toEqual([]);
  });

  it('keeps refresh between 1m and 24h', () => {
    expect(refreshMs('5m')).toBe(300_000);
    expect(messages(base({ refresh: '30s' }))).not.toEqual([]);
    expect(messages(base({ refresh: '0m' }))).not.toEqual([]);
    expect(messages(base({ refresh: '25h' }))).not.toEqual([]);
    expect(messages(base({ refresh: '1h' }))).toEqual([]);
  });
});

describe('links', () => {
  it('keeps http and https only', () => {
    expect(safeLink('https://example.com/a?b=1')).toBe('https://example.com/a?b=1');
    expect(safeLink('http://example.com')).toBe('http://example.com');
    for (const bad of [
      'javascript:alert(1)',
      'JavaScript:alert(1)',
      'file:///etc/passwd',
      'vscode://x',
      '/relative',
      '//example.com',
      'https://user:pw@example.com',
      'data:text/html,x',
      'https://exa mple.com',
      42,
      null,
    ])
      expect(safeLink(bad)).toBeNull();
    expect(linkHost('https://example.com:8080/x')).toBe('example.com:8080');
    expect(linkHost('javascript:alert(1)')).toBe('');
  });

  it('rejects non-http links in a spec at parse time', () => {
    const src = base().sources!.web!;
    const w = base().widgets[0]!;
    const statLink = (link: string) =>
      messages(base({ widgets: [{ ...w, props: { label: 'Failed', link } } as never] }));
    expect(statLink('https://example.com/failed')).toEqual([]);
    expect(statLink('javascript:alert(1)')[0]).toMatch(/http or https/);
    expect(statLink('file:///tmp/x')[0]).toMatch(/http or https/);

    const sourceLink = (link: string) => messages(base({ sources: { web: { ...src, link } } }));
    expect(sourceLink('url')).toEqual([]);
    expect(sourceLink('https://example.com/items/{{id}}')).toEqual([]);
    expect(sourceLink('javascript:alert({{id}})')).not.toEqual([]);
    expect(sourceLink('ftp://example.com/{{id}}')).not.toEqual([]);
    // The host must be literal, so the data can't choose where a link goes.
    expect(sourceLink('https://{{host}}/items')).not.toEqual([]);

    const text = (markdown: string) =>
      messages(
        base({ widgets: [{ id: 'note', type: 'text', x: 0, y: 1, w: 4, h: 1, props: { markdown } }] }),
      );
    expect(text('See [the runbook](https://example.com/run).')).toEqual([]);
    expect(text('[x](javascript:alert(1))')[0]).toMatch(/http or https/);
  });
});

describe('widget props', () => {
  it('needs series or group on charts, and max or maxField on progress', () => {
    const line = (props: object) =>
      WidgetSchema.safeParse({ id: 'a', type: 'line', x: 0, y: 0, w: 6, h: 2, data: { source: 's' }, props })
        .success;
    expect(line({ label: 'L', x: 'day', series: [{ field: 'n', label: 'N' }] })).toBe(true);
    expect(line({ label: 'L', x: 'day', group: { by: 'app', y: 'n' } })).toBe(true);
    expect(line({ label: 'L', x: 'day' })).toBe(false);
    expect(
      line({
        label: 'L',
        x: 'day',
        series: Array.from({ length: 5 }, (_, i) => ({ field: `f${i}`, label: `${i}` })),
      }),
    ).toBe(false);
    expect(WIDGET_PROPS.progress.safeParse({ label: 'P' }).success).toBe(false);
    expect(WIDGET_PROPS.progress.safeParse({ label: 'P', max: 10 }).success).toBe(true);
  });

  it('gives static widgets no data', () => {
    expect(
      WidgetSchema.safeParse({
        id: 's',
        type: 'section',
        x: 0,
        y: 0,
        w: 12,
        h: 1,
        props: { title: 'Uptime' },
        data: { source: 'x' },
      }).success,
    ).toBe(false);
    expect(
      WidgetSchema.safeParse({ id: 's', type: 'stat', x: 0, y: 0, w: 3, h: 1, props: { label: 'S' } })
        .success,
    ).toBe(false);
  });
});

describe('widget catalog', () => {
  it('has one entry for every widget kind in the schema', () => {
    expect(WIDGET_CATALOG.map((e) => e.kind).sort()).toEqual([...WIDGET_KINDS].sort());
    const schemaKinds = WidgetSchema.options.map((o) => o.shape.type.value).sort();
    expect(schemaKinds).toEqual([...WIDGET_KINDS].sort());
  });

  it('describes each kind with JSON Schema props and an example that parses', () => {
    const widgets = WIDGET_CATALOG.map((e, i) => ({ ...e.example.widget, y: i * 8 }));
    const spec = parseDashboardSpec({
      version: 1,
      id: 'catalog',
      title: 'Catalog',
      sources: {
        example: { server: 'example', tool: 'list', read: { from: 'structured' } },
        incidents: { server: 'example', tool: 'incidents', read: { from: 'text-json' } },
      },
      widgets,
    });
    expect(spec.widgets).toHaveLength(WIDGET_KINDS.length);
    for (const e of WIDGET_CATALOG) {
      expect(e.props.type).toBe('object');
      expect(e.summary.length).toBeGreaterThan(10);
      expect(e.size.w).toBeLessThanOrEqual(12);
      expect(e.size.minW).toBeLessThanOrEqual(e.size.w);
      expect(e.rows === 'none').toBe(e.kind === 'text' || e.kind === 'section');
    }
  });

  it('serializes for the agent as plain JSON', () => {
    const json = JSON.parse(JSON.stringify(widgetCatalogForAgent()));
    expect(json.layout.columns).toBe(12);
    expect(json.widgets.map((w: { kind: string }) => w.kind)).toEqual([...WIDGET_KINDS]);
    expect(JSON.stringify(json)).not.toContain('undefined');
  });

  it('rejects a spec whose props break a kind’s schema', () => {
    const r = DashboardSpecSchema.safeParse(
      base({ widgets: [{ ...base().widgets[0]!, props: { label: '' } } as never] }),
    );
    expect(r.success).toBe(false);
  });
});
