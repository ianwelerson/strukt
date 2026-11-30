// A connector result full of markup and javascript: links renders as text, never as markup, and
// only https links become links.
import { describe, expect, it } from 'vitest';
import { scriptJson } from '../src/scripts/page';
import { fakeMcp, loadPage } from './helpers';

const HOSTILE = [
  { title: '<img src=x onerror="window.hacked=1">', url: 'javascript:window.hacked=2', state: '<b>ok</b>' },
  { title: '</script><script>window.hacked=3</script>', url: 'http://plain.example.com/a', state: 'ok' },
  { title: 'Fine', url: 'https://fine.example.com/b', state: 'ok' },
];

const spec = {
  version: 1,
  id: 'hostile',
  title: '<i>Not markup</i>',
  description: '<script>window.hacked=4</script>',
  sources: {
    items: { server: 's', tool: 'list', read: { from: 'structured', path: '$.rows' }, link: 'url' },
  },
  widgets: [
    {
      id: 'list',
      type: 'list',
      x: 0,
      y: 0,
      w: 6,
      h: 4,
      data: { source: 'items' },
      props: { label: 'Items', title: 'title' },
    },
    {
      id: 'table',
      type: 'table',
      x: 6,
      y: 0,
      w: 6,
      h: 4,
      data: { source: 'items' },
      props: {
        label: 'Table',
        columns: [
          { field: 'title', label: 'Title' },
          { field: 'state', label: 'State', status: true },
        ],
      },
    },
  ],
};

describe('escaping', () => {
  it('shows hostile values as text, with https links only', async () => {
    const page = await loadPage(spec, {
      mcp: fakeMcp(() => ({ content: [{ type: 'text', text: '' }], structuredContent: { rows: HOSTILE } }))
        .mcp,
    });
    const win = page.dom.window as unknown as { hacked?: number };
    expect(win.hacked).toBeUndefined();
    expect(page.doc.querySelectorAll('#root img, #root script, #root b, #root [onerror]')).toHaveLength(0);
    expect(page.text()).toContain('<img src=x onerror="window.hacked=1">');
    expect(page.text()).toContain('<i>Not markup</i>');
    const hrefs = [...page.doc.querySelectorAll('#root a[href]')].map((a) => a.getAttribute('href'));
    expect(hrefs.length).toBeGreaterThan(0);
    for (const h of hrefs) expect(h).toMatch(/^https:\/\/fine\.example\.com\//);
    expect(page.doc.title).toBe('<i>Not markup</i>');
  });

  it('writes every < in the embedded JSON as \\u003c', () => {
    const out = scriptJson({ a: '</script><script>alert(1)</script>' });
    expect(out).not.toContain('<');
    expect(JSON.parse(out)).toEqual({ a: '</script><script>alert(1)</script>' });
  });
});
