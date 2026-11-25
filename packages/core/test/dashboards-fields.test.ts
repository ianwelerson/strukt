import { parseDashboardSpec, rowsHaveField, sampledFields } from '@strukt/shared';
import { describe, expect, it } from 'vitest';
import { fieldProblems } from '../src';

const rows = {
  mail: [
    { id: 'e1', last_event: 'delivered', created_at: '2026-11-07T10:00:00Z', meta: { domain: 'a.com' } },
    { id: 'e2', last_event: 'bounced', created_at: '2026-11-07T11:00:00Z', meta: { domain: 'b.com' } },
    { id: 'e3', last_event: 'delivered', created_at: '2026-11-07T12:00:00Z', url: 'https://example.com/e3' },
  ],
  deploys: [{ app: 'web', at: '2026-11-07T09:00:00Z' }],
};
const source = (server: string) => ({ server, tool: 't', read: { from: 'structured', path: '$' } });
const spec = (widgets: unknown[]) =>
  parseDashboardSpec({
    version: 1,
    id: 'x',
    title: 'X',
    sources: { mail: source('resend'), deploys: source('hosting') },
    widgets,
  });
const at = (i: number) => ({ x: 0, y: i, w: 6, h: 1 });

describe('sampled fields', () => {
  it('names each field with its path and type, and the few values of a text field', () => {
    expect(sampledFields(rows.mail)).toEqual([
      { path: 'id', type: 'string', rows: 3 },
      { path: 'last_event', type: 'string', rows: 3, values: ['bounced', 'delivered'] },
      { path: 'created_at', type: 'time', rows: 3 },
      { path: 'meta.domain', type: 'string', rows: 2 },
      { path: 'url', type: 'url', rows: 1 },
    ]);
    expect(sampledFields([{ n: 1, ok: true, tags: ['a'], none: null }])).toEqual([
      { path: 'n', type: 'number', rows: 1 },
      { path: 'ok', type: 'boolean', rows: 1 },
      { path: 'tags', type: 'list', rows: 1 },
      { path: 'none', type: 'empty', rows: 0 },
    ]);
    expect(rowsHaveField(rows.mail, 'meta.domain')).toBe(true);
    expect(rowsHaveField(rows.mail, 'meta.nope')).toBe(false);
  });
});

describe('never chart a missing field', () => {
  it('passes widgets whose every field is in the sample', () => {
    const s = spec([
      {
        id: 'a',
        type: 'stat',
        ...at(0),
        data: { source: 'mail', filter: { last_event: 'bounced' }, reduce: 'count' },
        props: { label: 'Bounced' },
      },
      {
        id: 'b',
        type: 'bar',
        ...at(1),
        data: { source: 'mail', bucket: { field: 'created_at', by: 'day' }, reduce: 'count' },
        props: { label: 'Per day', x: 'day', series: [{ field: 'count', label: 'Emails' }] },
      },
      {
        id: 'c',
        type: 'list',
        ...at(2),
        data: { source: 'mail', sort: { field: 'created_at' } },
        props: {
          label: 'Latest',
          title: 'id',
          meta: 'meta.domain',
          status: 'last_event',
          time: 'created_at',
        },
      },
      {
        id: 'd',
        type: 'timeline',
        ...at(3),
        data: {
          merge: [
            { source: 'mail', time: 'created_at', title: 'id' },
            { source: 'deploys', time: 'at', title: 'app' },
          ],
        },
        props: { label: 'Events', kinds: [{ value: 'mail', label: 'Mail' }] },
      },
      {
        id: 'e',
        type: 'bar',
        ...at(4),
        data: { source: 'mail', groupBy: 'last_event', reduce: 'count' },
        props: { label: 'By event', x: 'last_event', series: [{ field: 'value', label: 'Emails' }] },
      },
    ]);
    expect(fieldProblems(spec([]), rows)).toEqual([]);
    expect(fieldProblems(s, rows)).toEqual([]);
  });

  it('names each field a widget reads that no sampled row has, with the fields the rows do have', () => {
    const s = spec([
      {
        id: 'failed',
        type: 'stat',
        ...at(0),
        data: { source: 'mail', filter: { status: 'failed' }, reduce: 'count' },
        props: { label: 'Failed' },
      },
      {
        id: 'opens',
        type: 'stat',
        ...at(1),
        data: { source: 'mail', reduce: { op: 'sum', field: 'opens' } },
        props: { label: 'Opens' },
      },
      {
        id: 'list',
        type: 'list',
        ...at(2),
        data: { source: 'mail', sort: { field: 'sent_at' } },
        props: { label: 'Latest', title: 'subject' },
      },
      {
        id: 'line',
        type: 'line',
        ...at(3),
        data: { source: 'mail', bucket: { field: 'created_at', by: 'day' }, reduce: 'count' },
        props: { label: 'Per day', x: 'week', series: [{ field: 'count', label: 'Emails' }] },
      },
    ]);
    const out = fieldProblems(s, rows);
    expect(out).toEqual([
      expect.stringMatching(
        /^widgets\.0 \(failed\): filter names status, which no sampled row has\. The rows have id, last_event, created_at/,
      ),
      expect.stringMatching(/^widgets\.1 \(opens\): reduce names opens/),
      expect.stringMatching(/^widgets\.2 \(list\): sort names sent_at/),
      expect.stringMatching(/^widgets\.2 \(list\): props\.title names subject/),
      expect.stringMatching(/^widgets\.3 \(line\): props\.x names week/),
    ]);
  });

  it('a filter that matches nothing in the sample still checks the props against the rows’ shape', () => {
    const s = spec([
      {
        id: 'a',
        type: 'list',
        ...at(0),
        data: { source: 'mail', filter: { last_event: 'failed' } },
        props: { label: 'Failed', title: 'id' },
      },
    ]);
    expect(fieldProblems(s, rows)).toEqual([]);
  });

  it('leaves alone widgets on a source that wasn’t sampled (it asks first) or gave no rows', () => {
    const s = spec([
      {
        id: 'a',
        type: 'stat',
        ...at(0),
        data: { source: 'mail', reduce: { op: 'sum', field: 'nope' } },
        props: { label: 'A' },
      },
    ]);
    expect(fieldProblems(s, rows, new Set(['mail']))).toEqual([]);
    expect(fieldProblems(s, { mail: [] })).toEqual([]);
  });
});
