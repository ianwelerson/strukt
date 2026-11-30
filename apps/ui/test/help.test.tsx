import { act, cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { DEFAULT_FEATURES, matchShortcut } from '@strukt/shared/browser';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { App, runCommand } from '../src/App';
import { TOPIC_ICONS } from '../src/help/Help';
import { buildGuide, GUIDE, resolvePage, searchGuide } from '../src/help/guide';
import { parseInline, parseMarkdown } from '../src/help/markdown';
import { useUi } from '../src/store';

const DOCS = join(__dirname, '../../../docs/user');
const mdFiles = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((d) =>
    d.isDirectory() ? mdFiles(join(dir, d.name)) : d.name.endsWith('.md') ? [join(dir, d.name)] : [],
  );

beforeEach(() => {
  localStorage.clear();
  useUi.setState({
    route: { view: 'help' },
    help: { page: 'README' },
    dialog: null,
    features: { ...DEFAULT_FEATURES },
  });
});
afterEach(cleanup);

describe('the guide markdown', () => {
  it('parses headings, lists, code, tables and quotes, and drops HTML comments', () => {
    const blocks = parseMarkdown(
      [
        '<!-- generated -->',
        '# Title',
        '',
        'One line',
        'wrapped.',
        '',
        '## The `.strukt/` folder',
        '',
        '- first',
        '  - nested',
        '- second',
        '  goes on',
        '',
        '1. one',
        '2. two',
        '',
        '```sh',
        'strukt status',
        '```',
        '',
        '| Key | What |',
        '| --- | ---- |',
        '| `a` | b \\| c |',
        '',
        '> A note',
      ].join('\n'),
    );
    expect(blocks.map((b) => b.kind)).toEqual([
      'heading',
      'para',
      'heading',
      'list',
      'list',
      'code',
      'table',
      'quote',
    ]);
    expect(blocks[1]).toEqual({ kind: 'para', text: 'One line wrapped.' });
    expect(blocks[2]).toMatchObject({ level: 2, id: 'the-strukt-folder' });
    expect(blocks[3]).toMatchObject({
      ordered: false,
      items: [
        { text: 'first', children: [{ text: 'nested', children: [] }] },
        { text: 'second goes on', children: [] },
      ],
    });
    expect(blocks[4]).toMatchObject({ ordered: true, start: 1 });
    expect(blocks[5]).toEqual({ kind: 'code', lang: 'sh', text: 'strukt status' });
    expect(blocks[6]).toEqual({ kind: 'table', head: ['Key', 'What'], rows: [['`a`', 'b | c']] });
  });

  it('parses inline code, bold, italic and links, and keeps HTML as text', () => {
    expect(parseInline('Run `a*b*` then **Save** in *Settings* [here](mcp.md#secrets) <b>x</b>')).toEqual([
      { kind: 'text', text: 'Run ' },
      { kind: 'code', text: 'a*b*' },
      { kind: 'text', text: ' then ' },
      { kind: 'bold', parts: [{ kind: 'text', text: 'Save' }] },
      { kind: 'text', text: ' in ' },
      { kind: 'italic', parts: [{ kind: 'text', text: 'Settings' }] },
      { kind: 'text', text: ' ' },
      { kind: 'link', href: 'mcp.md#secrets', parts: [{ kind: 'text', text: 'here' }] },
      { kind: 'text', text: ' <b>x</b>' },
    ]);
  });

  it('resolves links between pages', () => {
    expect(resolvePage('README', 'mcp.md')).toBe('mcp');
    expect(resolvePage('README', 'reference/cli.md')).toBe('reference/cli');
    expect(resolvePage('reference/settings', '../concepts.md')).toBe('concepts');
  });
});

describe('the bundled guide', () => {
  it('bundles every page of docs/user/, README first and in its order', () => {
    // The guides of products in a host app (docs/user/orca/, docs/user/skills/) belong to those
    // products (ADR 0071, 0077).
    const other = (f: string) => f.startsWith(join(DOCS, 'orca/')) || f.startsWith(join(DOCS, 'skills/'));
    expect(GUIDE).toHaveLength(mdFiles(DOCS).filter((f) => !other(f)).length);
    expect(GUIDE.some((p) => p.id.startsWith('orca/') || p.id.startsWith('skills/'))).toBe(false);
    expect(GUIDE.map((p) => p.id).slice(0, 4)).toEqual(['README', 'getting-started', 'concepts', 'screens']);
    expect(GUIDE.map((p) => p.id)).toContain('reference/settings');
    for (const page of GUIDE) expect(page.title, page.id).not.toMatch(/\.md$/);
  });

  it('orders pages the README does not link after it, by name', () => {
    const pages = buildGuide({
      'x/docs/user/README.md': '# Guide\n\n- [B](b.md)',
      'x/docs/user/a.md': '# A',
      'x/docs/user/b.md': '# B',
    });
    expect(pages.map((p) => p.id)).toEqual(['README', 'b', 'a']);
  });

  it('finds sections by every word, headings first', () => {
    const hits = searchGuide('oauth');
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0]).toMatchObject({ page: { id: 'mcp' }, section: { anchor: 'signing-in-oauth' } });
    expect(
      searchGuide('keychain secrets').every((h) => /keychain/i.test(h.section.text + h.section.heading)),
    ).toBe(true);
    expect(searchGuide('zzqqxx')).toEqual([]);
    expect(searchGuide('  ')).toEqual([]);
  });
});

describe('Help', () => {
  const contents = () => within(screen.getByRole('navigation', { name: 'Contents' }));

  it('shows the guide with its contents, and opens pages and their sections', async () => {
    render(<App />);
    expect(screen.getByRole('heading', { level: 1, name: 'Help' })).toBeTruthy();
    expect(screen.getByRole('article', { name: 'Strukt user guide' })).toBeTruthy();
    await userEvent.click(contents().getByRole('button', { name: 'MCP servers' }));
    expect(screen.getByRole('article', { name: 'MCP servers' })).toBeTruthy();
    expect(useUi.getState().help).toEqual({ page: 'mcp' });
    // The open page's sections sit under it in the contents.
    await userEvent.click(contents().getByRole('button', { name: 'Secrets' }));
    expect(useUi.getState().help).toEqual({ page: 'mcp', anchor: 'secrets' });
    expect(document.getElementById('help-secrets')?.textContent).toBe('Secrets');
    expect(document.body.textContent).not.toContain('undefined');
  });

  it('follows links to other pages in Help and opens the web in the browser', async () => {
    render(<App />);
    const doc = within(screen.getByRole('article', { name: 'Strukt user guide' }));
    await userEvent.click(doc.getByRole('link', { name: 'Settings' }));
    expect(useUi.getState().help).toEqual({ page: 'reference/settings' });
    expect(screen.getByRole('article', { name: 'Settings reference' })).toBeTruthy();
    useUi.getState().openHelp('getting-started');
    const web = await screen.findAllByRole('link');
    for (const a of web.filter((l) => /^https?:/.test(l.getAttribute('href') ?? '')))
      expect(a.getAttribute('target')).toBe('_blank');
  });

  it('searches the guide and opens a result', async () => {
    render(<App />);
    await userEvent.type(screen.getByRole('searchbox', { name: 'Search the guide' }), 'oauth');
    const results = within(screen.getByRole('list', { name: 'Search results' }));
    await userEvent.click(results.getAllByRole('listitem')[0]!);
    expect(useUi.getState().help).toEqual({ page: 'mcp', anchor: 'signing-in-oauth' });
    expect((screen.getByRole('searchbox', { name: 'Search the guide' }) as HTMLInputElement).value).toBe('');
    await userEvent.type(screen.getByRole('searchbox', { name: 'Search the guide' }), 'zzqqxx');
    expect(screen.getByText('Nothing in the guide matches “zzqqxx”.')).toBeTruthy();
  });

  it('gives every topic its own icon', () => {
    for (const p of GUIDE) expect(TOPIC_ICONS[p.id], `TOPIC_ICONS in Help.tsx has no ${p.id}`).toBeTruthy();
    for (const id of Object.keys(TOPIC_ICONS))
      expect(
        GUIDE.some((p) => p.id === id),
        id,
      ).toBe(true);
    render(<App />);
    const icons = contents()
      .getAllByRole('button')
      .map((b) => b.querySelector('svg')?.getAttribute('class'))
      .filter(Boolean);
    // The open page's sections have no icon, every page has one.
    expect(icons.length).toBe(GUIDE.length);
    // lucide names each icon in its class: no two topics share one.
    expect(new Set(icons).size).toBe(icons.length);
  });

  it('fades a new topic in at its top, and only scrolls for a section', async () => {
    render(<App />);
    const pane = () => document.querySelector('[data-pane]')!;
    expect(pane().getAttribute('data-pane')).toBe('README');
    const first = pane();
    await userEvent.click(contents().getByRole('button', { name: 'MCP servers' }));
    expect(pane().getAttribute('data-pane')).toBe('mcp');
    // A new element, so its fade-in plays.
    expect(pane()).not.toBe(first);
    const mcp = pane();
    await userEvent.click(contents().getByRole('button', { name: 'Secrets' }));
    expect(pane()).toBe(mcp);
  });

  it('opens from the title row and ⌘?', async () => {
    // Settings has no footer: each section links to its part of the guide instead.
    useUi.setState({ route: { view: 'home' } });
    render(<App />);
    await userEvent.click(within(screen.getByTestId('titlebar')).getByRole('button', { name: 'Help' }));
    expect(useUi.getState().route).toEqual({ view: 'help' });
    useUi.getState().go({ view: 'settings' });
    expect(matchShortcut({ key: '?', metaKey: true, shiftKey: true, ctrlKey: false, altKey: false })).toBe(
      'help',
    );
    runCommand('help');
    expect(useUi.getState().route).toEqual({ view: 'help' });
  });

  it('links each Settings section to its part of the guide', async () => {
    useUi.setState({ route: { view: 'settings' }, settingsSection: 'memory' });
    render(<App />);
    const title = screen.getByRole('heading', { level: 2, name: 'Memory' }).parentElement!;
    await userEvent.click(within(title).getByRole('button', { name: 'Help' }));
    expect(useUi.getState().help).toEqual({ page: 'reference/settings', anchor: 'memory' });
    expect(document.getElementById('help-memory')).toBeTruthy();
  });
});

describe('Help from the title row', () => {
  it('opens on the section for the screen you are on', async () => {
    useUi.setState({ route: { view: 'mcp' } });
    render(<App />);
    await userEvent.click(within(screen.getByTestId('titlebar')).getByRole('button', { name: 'Help' }));
    expect(useUi.getState().help).toEqual({ page: 'mcp' });
    act(() => useUi.setState({ route: { view: 'work' } }));
    await userEvent.click(within(screen.getByTestId('titlebar')).getByRole('button', { name: 'Help' }));
    expect(useUi.getState().help).toEqual({ page: 'screens', anchor: 'work' });
  });
});
