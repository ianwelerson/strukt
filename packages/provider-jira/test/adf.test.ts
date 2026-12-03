import { describe, expect, it } from 'vitest';
import { adfToMarkdown, markdownToAdf, type AdfNode } from '../src';

const doc = (...content: AdfNode[]) => ({ type: 'doc', version: 1, content });
const p = (...content: AdfNode[]): AdfNode => ({ type: 'paragraph', content });
const t = (text: string, ...marks: string[]): AdfNode =>
  marks.length ? { type: 'text', text, marks: marks.map((type) => ({ type })) } : { type: 'text', text };

describe('ADF to markdown', () => {
  it('reads marks, links, mentions, emoji, cards, dates and line breaks', () => {
    expect(
      adfToMarkdown(
        doc(
          p(
            t('bold', 'strong'),
            t(' '),
            t('it', 'em'),
            t(' '),
            t('gone', 'strike'),
            t(' '),
            t('x()', 'code', 'strong'),
            { type: 'hardBreak' },
            {
              type: 'text',
              text: 'site',
              marks: [{ type: 'link', attrs: { href: 'https://acme.example' } }],
            },
            t(' '),
            { type: 'mention', attrs: { id: 'a1', text: '@Sam Lee' } },
            t(' '),
            { type: 'emoji', attrs: { shortName: ':tada:', text: '🎉' } },
            t(' '),
            { type: 'inlineCard', attrs: { url: 'https://acme.atlassian.net/browse/SHOP-1' } },
            t(' '),
            { type: 'status', attrs: { text: 'BLOCKED' } },
            t(' '),
            { type: 'date', attrs: { timestamp: '1764547200000' } },
          ),
        ),
      ),
    ).toBe(
      '**bold** *it* ~~gone~~ `x()`\n[site](https://acme.example) @Sam Lee 🎉 https://acme.atlassian.net/browse/SHOP-1 [BLOCKED] 2025-12-01',
    );
  });

  it('reads headings, lists, nested lists, tasks, code, quotes, panels, rules and tables', () => {
    const md = adfToMarkdown(
      doc(
        { type: 'heading', attrs: { level: 2 }, content: [t('Plan')] },
        {
          type: 'orderedList',
          attrs: { order: 3 },
          content: [
            {
              type: 'listItem',
              content: [
                p(t('three')),
                { type: 'bulletList', content: [{ type: 'listItem', content: [p(t('inner'))] }] },
              ],
            },
            { type: 'listItem', content: [p(t('four'))] },
          ],
        },
        {
          type: 'taskList',
          content: [
            { type: 'taskItem', attrs: { state: 'DONE' }, content: [t('ship')] },
            { type: 'taskItem', attrs: { state: 'TODO' }, content: [t('tell')] },
          ],
        },
        { type: 'codeBlock', attrs: { language: 'ts' }, content: [t('const a = 1;\nconst b = 2;')] },
        { type: 'blockquote', content: [p(t('quoted'))] },
        { type: 'panel', attrs: { panelType: 'info' }, content: [p(t('note'))] },
        { type: 'rule' },
        {
          type: 'table',
          content: [
            {
              type: 'tableRow',
              content: [
                { type: 'tableHeader', content: [p(t('A'))] },
                { type: 'tableHeader', content: [p(t('B'))] },
              ],
            },
            {
              type: 'tableRow',
              content: [
                { type: 'tableCell', content: [p(t('1'))] },
                { type: 'tableCell', content: [p(t('a|b'))] },
              ],
            },
          ],
        },
        { type: 'mediaSingle', content: [{ type: 'media', attrs: { id: 'm1' } }] },
      ),
    );
    expect(md).toBe(
      [
        '## Plan',
        '3. three\n\n   - inner\n4. four',
        '- [x] ship\n- [ ] tell',
        '```ts\nconst a = 1;\nconst b = 2;\n```',
        '> quoted',
        '> note',
        '---',
        '| A | B |\n| --- | --- |\n| 1 | a\\|b |',
      ].join('\n\n'),
    );
  });

  it('keeps the text of nodes it doesn’t know, and takes empty and plain values as they are', () => {
    expect(adfToMarkdown(doc({ type: 'expand', attrs: { title: 'More' }, content: [p(t('hidden'))] }))).toBe(
      'hidden',
    );
    expect(adfToMarkdown(doc({ type: 'someFutureInline', content: [t('kept')] } as AdfNode))).toBe('kept');
    expect(adfToMarkdown(null)).toBe('');
    expect(adfToMarkdown(undefined)).toBe('');
    expect(adfToMarkdown('plain')).toBe('plain');
    expect(adfToMarkdown(doc())).toBe('');
  });
});

describe('markdown to ADF', () => {
  it('writes inline marks, links and line breaks', () => {
    expect(
      markdownToAdf('**Bold** and *em*, _em too_, ~~old~~, `code`\n[a **link**](https://acme.example)'),
    ).toEqual(
      doc(
        p(
          t('Bold', 'strong'),
          t(' and '),
          t('em', 'em'),
          t(', '),
          t('em too', 'em'),
          t(', '),
          t('old', 'strike'),
          t(', '),
          t('code', 'code'),
          { type: 'hardBreak' },
          { type: 'text', text: 'a ', marks: [{ type: 'link', attrs: { href: 'https://acme.example' } }] },
          {
            type: 'text',
            text: 'link',
            marks: [{ type: 'link', attrs: { href: 'https://acme.example' } }, { type: 'strong' }],
          },
        ),
      ),
    );
  });

  it('leaves snake_case, a lone star and unsafe links as text', () => {
    expect(markdownToAdf('use snake_case_names and 2 * 3 [x](javascript:alert)')).toEqual(
      doc(p(t('use snake_case_names and 2 * 3 [x](javascript:alert)'))),
    );
  });

  it('writes headings, lists, code blocks, quotes and rules', () => {
    expect(
      markdownToAdf(
        '# Title\n\n- one\n- two\n  more\n\n3. three\n4. four\n\n```sh\npnpm test\n```\n\n> said\n> twice\n\n---',
      ),
    ).toEqual(
      doc(
        { type: 'heading', attrs: { level: 1 }, content: [t('Title')] },
        {
          type: 'bulletList',
          content: [
            { type: 'listItem', content: [p(t('one'))] },
            { type: 'listItem', content: [p(t('two'), { type: 'hardBreak' }, t('more'))] },
          ],
        },
        {
          type: 'orderedList',
          attrs: { order: 3 },
          content: [
            { type: 'listItem', content: [p(t('three'))] },
            { type: 'listItem', content: [p(t('four'))] },
          ],
        },
        { type: 'codeBlock', attrs: { language: 'sh' }, content: [t('pnpm test')] },
        { type: 'blockquote', content: [p(t('said'), { type: 'hardBreak' }, t('twice'))] },
        { type: 'rule' },
      ),
    );
  });

  it('writes nested lists under their item', () => {
    expect(markdownToAdf('- a\n  - b\n- c')).toEqual(
      doc({
        type: 'bulletList',
        content: [
          {
            type: 'listItem',
            content: [
              p(t('a')),
              { type: 'bulletList', content: [{ type: 'listItem', content: [p(t('b'))] }] },
            ],
          },
          { type: 'listItem', content: [p(t('c'))] },
        ],
      }),
    );
  });

  it('writes an empty document as one empty paragraph', () => {
    expect(markdownToAdf('  ')).toEqual({ type: 'doc', version: 1, content: [{ type: 'paragraph' }] });
  });

  it('reads back what it writes', () => {
    for (const md of [
      'A note from the contract suite.',
      '**Done** in [#42](https://github.example/acme/shop/pull/42).',
      '## Steps\n\n1. one\n2. two\n\n- a\n- b',
      '```\ncode here\n```',
      '> quoted',
    ])
      expect(adfToMarkdown(markdownToAdf(md))).toBe(md);
  });
});
