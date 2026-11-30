// The page engine, built for the browser as a page bundles it, gives the same rows as the core in
// Node for every widget of acme-shop's dashboards, from the acme-ops mock server's results.
import { vmPatternRunner } from '@strukt/core/dashboards/pattern';
import { readResult, shapeRows } from '@strukt/core/dashboards/read';
import { transform } from '@strukt/core/dashboards/transforms';
import {
  bindDataVars,
  DashboardSpecSchema,
  effectiveVars,
  type DashboardRow,
  type WidgetData,
} from '@strukt/shared';
import { beforeAll, describe, expect, it } from 'vitest';
import type * as PageEngine from '../src/page-engine';
import { acmeSpec, browserBuild, callAcme } from './helpers';

let engine: typeof PageEngine;
let code: string;
beforeAll(async () => {
  ({ module: engine, code } = await browserBuild<typeof PageEngine>('page-engine.ts'));
}, 30_000);

describe('the page engine bundle', () => {
  it('leaves zod and Node out', () => {
    expect(code).not.toMatch(/\bZodType\b|from ["']zod["']|\$ZodType/);
    expect(code).not.toMatch(/from ["']node:/);
  });

  for (const id of ['ops', 'sales'] as const)
    it(`gives the core's rows for every widget of ${id}.json`, async () => {
      const spec = DashboardSpecSchema.parse(acmeSpec(id));
      const vars = effectiveVars(spec, null);
      const ids = Object.keys(spec.sources);
      const results = await callAcme(
        ids.map((s) => ({ tool: spec.sources[s]!.tool!, args: spec.sources[s]!.args })),
      );
      const now = Date.now();
      const core: Record<string, DashboardRow[]> = {};
      const page: Record<string, PageEngine.SourceState> = {};
      ids.forEach((s, i) => {
        const source = spec.sources[s]!;
        const raw = {
          text: results[i]!.content.map((c) => c.text ?? '').join('\n'),
          structured: results[i]!.structuredContent,
        };
        const read = readResult(source.read, raw, source.tool!, vmPatternRunner);
        if (!read.ok) throw new Error(read.error);
        core[s] = shapeRows(source, read.rows);
        const rows = engine.rowsOfResult(source, engine.rawOf(results[i]!));
        if (!rows.ok) throw new Error(rows.error);
        page[s] = { rows: rows.rows, truncated: rows.truncated, at: now, problem: null, intervalMs: 60_000 };
      });
      const out = engine.resultsOf(spec, page, vars, now);
      let compared = 0;
      for (const w of spec.widgets) {
        if (w.type === 'text' || w.type === 'section') continue;
        const data = (w as { data: WidgetData }).data;
        const expected = transform(bindDataVars(data, vars), core).rows;
        expect(out[w.id]!.rows, w.id).toEqual(expected);
        expect(out[w.id]!.error, w.id).toBeUndefined();
        compared++;
      }
      expect(compared).toBeGreaterThan(3);
    });
});

describe('page engine states', () => {
  it('shows nothing before a source gives rows, and marks late or failed rows not current', async () => {
    const data = { source: 'a', reduce: { op: 'count' as const, as: 'value' } } as WidgetData;
    const now = 10_000_000;
    const waiting = engine.widgetResultOf(data, { a: engine.emptySource(60_000) }, {}, now);
    expect(waiting.rows).toEqual([]);
    const late = engine.widgetResultOf(
      data,
      { a: { rows: [{ x: 1 }], truncated: false, at: now - 200_000, problem: null, intervalMs: 60_000 } },
      {},
      now,
    );
    expect(late).toMatchObject({ rows: [{ value: 1 }], stale: true, updatedAt: now - 200_000 });
    const failed = engine.widgetResultOf(
      data,
      {
        a: {
          rows: [{ x: 1 }],
          truncated: false,
          at: now,
          problem: {
            kind: 'unavailable',
            reason: 'Linear didn’t answer.',
            fix: 'wait',
            fixLabel: 'Tries again by itself',
          },
          intervalMs: 60_000,
        },
      },
      {},
      now,
    );
    expect(failed).toMatchObject({ stale: true, error: 'Linear didn’t answer.' });
  });

  it('fills time templates per hour, so a call keeps one identity within it', () => {
    const source = {
      server: 's',
      tool: 't',
      args: { since: '{{now-7d}}', at: '{{now}}' },
      read: { from: 'structured', path: '$' },
    } as never;
    const a = engine.argsOf(source, { now: Date.parse('2026-11-29T10:05:00Z'), vars: {} });
    const b = engine.argsOf(source, { now: Date.parse('2026-11-29T10:59:59Z'), vars: {} });
    const c = engine.argsOf(source, { now: Date.parse('2026-11-29T11:00:00Z'), vars: {} });
    expect(a).toEqual(b);
    expect(a).toEqual({ at: '2026-11-29T10:00:00.000Z', since: '2026-11-22T10:00:00.000Z' });
    expect(c).not.toEqual(a);
  });

  it('keeps refreshes for the keep window, each row stamped', () => {
    const day = 86_400_000;
    let h = engine.addKept([], [{ v: 1 }], 0, '2d');
    h = engine.addKept(h, [{ v: 2 }], day, '2d');
    h = engine.addKept(h, [{ v: 3 }], 2 * day + 1, '2d');
    expect(h.map((x) => x.at)).toEqual([day, 2 * day + 1]);
    expect(engine.keptRows(h).rows).toEqual([
      { v: 2, _at: new Date(day).toISOString() },
      { v: 3, _at: new Date(2 * day + 1).toISOString() },
    ]);
  });

  it('reads a model answer into the named scalar fields only', () => {
    const source = { server: 's', tool: 't', read: { from: 'model', fields: ['name', 'n'] } } as never;
    const out = engine.rowsOfModel(
      source,
      JSON.stringify({ rows: [{ name: 'a', n: 2, extra: 1 }, { name: { x: 1 } }] }),
    );
    expect(out).toEqual({
      ok: true,
      rows: [
        { name: 'a', n: 2 },
        { name: null, n: null },
      ],
      truncated: false,
    });
    expect(engine.rowsOfModel(source, 'not json')).toEqual({
      ok: false,
      error: 'The model’s answer wasn’t rows.',
    });
  });
});
