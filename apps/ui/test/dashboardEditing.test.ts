/** D18.8: the grid rules, links, undo and the JSON view, without React. */
import { parseDashboardSpec, safeParseDashboardSpec, type DashboardSpec } from '@strukt/shared/browser';
import { describe, expect, it } from 'vitest';
import {
  blankSpec,
  compact,
  copySpec,
  freeSpot,
  itemLinkProblem,
  overlaps,
  placeWidget,
  readSpecText,
  record,
  redo,
  slug,
  startHistory,
  statLinkProblem,
  undo,
} from '../src/project/dashboards/editing';

const stat = (id: string, x: number, y: number, w = 3, h = 1) => ({
  id,
  type: 'stat' as const,
  x,
  y,
  w,
  h,
  data: { source: 's' },
  props: { label: id },
});
const spec = (): DashboardSpec =>
  parseDashboardSpec({
    version: 1,
    id: 'd',
    title: 'D',
    sources: { s: { server: 'srv', tool: 'list', read: { from: 'structured' } } },
    widgets: [stat('a', 0, 0), stat('b', 3, 0), stat('c', 0, 1, 6, 2), stat('e', 6, 1, 6, 1)],
  });

const noOverlaps = (s: DashboardSpec) =>
  s.widgets.every((a, i) => s.widgets.every((b, j) => i === j || !overlaps(a, b)));

describe('the grid', () => {
  it('moves a widget onto another and pushes the other down; nothing overlaps', () => {
    const next = placeWidget(spec(), 'a', { x: 3, y: 0 })!;
    expect(next.widgets.find((w) => w.id === 'a')).toMatchObject({ x: 3, y: 0 });
    expect(next.widgets.find((w) => w.id === 'b')!.y).toBeGreaterThanOrEqual(1);
    expect(noOverlaps(next)).toBe(true);
    expect(safeParseDashboardSpec(next).success).toBe(true);
  });

  it('keeps every move and resize on the 12 columns and valid', () => {
    let s = spec();
    const moves = [
      ['a', { x: 11 }],
      ['b', { w: 12 }],
      ['c', { x: -4, y: -3 }],
      ['e', { h: 20 }],
      ['a', { x: 4, y: 1, w: 7 }],
      ['b', { w: 0 }],
      ['c', { y: 0 }],
    ] as const;
    for (const [id, to] of moves) {
      s = placeWidget(s, id, to) ?? s;
      expect(noOverlaps(s)).toBe(true);
      expect(safeParseDashboardSpec(s).success).toBe(true);
      for (const w of s.widgets) {
        expect(w.x + w.w).toBeLessThanOrEqual(12);
        expect(w.h).toBeLessThanOrEqual(8);
        expect(w.w).toBeGreaterThanOrEqual(2); // a stat's narrowest
      }
    }
  });

  it('finds the first free place, and closes gaps without overlaps', () => {
    const s = spec();
    expect(freeSpot(s.widgets, 3, 1)).toEqual({ x: 6, y: 0 });
    expect(freeSpot(s.widgets, 12, 1)).toEqual({ x: 0, y: 3 });
    const spaced = { ...s, widgets: s.widgets.map((w) => ({ ...w, y: w.y + 3 })) } as DashboardSpec;
    const tight = compact(spaced.widgets);
    expect(tight.find((w) => w.id === 'a')!.y).toBe(0);
    expect(noOverlaps({ ...s, widgets: tight })).toBe(true);
  });

  it('returns null for a move that changes nothing', () => {
    expect(placeWidget(spec(), 'a', { x: 0, y: 0 })).toBeNull();
  });
});

describe('links', () => {
  it('takes only http and https for a stat', () => {
    expect(statLinkProblem('https://example.com/deploys')).toBeNull();
    expect(statLinkProblem('')).toBeNull();
    expect(statLinkProblem('javascript:alert(1)')).toMatch(/http or https/);
    expect(statLinkProblem('file:///etc/passwd')).toMatch(/http or https/);
    expect(statLinkProblem('/relative')).toMatch(/http or https/);
  });

  it('takes a field or a template with a fixed host for items', () => {
    expect(itemLinkProblem('inspectorUrl')).toBeNull();
    expect(itemLinkProblem('https://example.com/items/{{id}}')).toBeNull();
    expect(itemLinkProblem('https://{{host}}/items')).toMatch(/host must be written out/);
    expect(itemLinkProblem('javascript:alert(1)')).toMatch(/Only http and https/);
    expect(itemLinkProblem('ftp://example.com/{{id}}')).toMatch(/Only http and https/);
    expect(itemLinkProblem('not a field')).toMatch(/field name/);
  });
});

describe('new, copied and undone', () => {
  it('makes blank and copied specs with free ids', () => {
    expect(slug('Release health!')).toBe('release-health');
    const b = blankSpec('Deploys', ['deploys']);
    expect(b.id).toBe('deploys-2');
    expect(safeParseDashboardSpec(b).success).toBe(true);
    const c = copySpec(spec(), ['d', 'd-copy']);
    expect(c).toMatchObject({ id: 'd-copy-2', title: 'D copy' });
  });

  it('undoes and redoes; typing in one field is one step', () => {
    const s0 = spec();
    let h = startHistory(s0);
    const s1 = { ...s0, title: 'D1' };
    const s2 = { ...s0, title: 'D12' };
    h = record(h, s1, 'title');
    h = record(h, s2, 'title');
    expect(h.past).toHaveLength(1);
    h = undo(h);
    expect(h.present).toBe(s0);
    h = redo(h);
    expect(h.present).toBe(s2);
  });

  it('reads the JSON view, with where each problem is', () => {
    const text = JSON.stringify(spec(), null, 2);
    expect(readSpecText(text, 'd').spec?.id).toBe('d');
    const bad = readSpecText('{"version": 1,', 'd');
    expect(bad.problems[0]!.message).toBe('This is not valid JSON.');
    const wrong = readSpecText(JSON.stringify({ ...spec(), widgets: [{ ...stat('x', 11, 0) }] }), 'd');
    expect(wrong.problems.map((p) => p.where)).toContain('widgets › 0 › w');
    const renamed = readSpecText(JSON.stringify({ ...spec(), id: 'other' }), 'd');
    expect(renamed.problems[0]!.message).toMatch(/Keep it as d/);
  });
});
