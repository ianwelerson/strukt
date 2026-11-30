/**
 * The user guide (docs/user/), bundled into the renderer when it is built, so Help works offline
 * and always matches the app it ships with. Pages are named by their path without `.md`
 * ("getting-started", "reference/settings"); the README is the guide's first page.
 */
import { parseMarkdown, plain, type Block } from './markdown';

// docs/user/orca/ and docs/user/skills/ are guides for products in a host app, not part of the app's Help (ADR 0071, 0077).
const RAW = import.meta.glob(
  ['../../../../docs/user/**/*.md', '!../../../../docs/user/orca/**', '!../../../../docs/user/skills/**'],
  {
    query: '?raw',
    import: 'default',
    eager: true,
  },
) as Record<string, string>;

export interface HelpSection {
  /** The heading's anchor; "" for the text before the first subheading. */
  anchor: string;
  heading: string;
  level: number;
  text: string;
}

export interface HelpPage {
  id: string;
  title: string;
  blocks: Block[];
  sections: HelpSection[];
}

export const GUIDE_HOME = 'README';

/** The page id a docs/user/ path names: "../../../../docs/user/mcp.md" → "mcp". */
const idOf = (path: string) => path.replace(/^.*docs\/user\//, '').replace(/\.md$/, '');

/** Resolves a relative `.md` link from one page: ("reference/cli", "../concepts.md") → "concepts". */
export function resolvePage(from: string, target: string): string {
  const parts = from.split('/').slice(0, -1);
  for (const seg of target.replace(/\.md$/, '').split('/')) {
    if (seg === '..') parts.pop();
    else if (seg && seg !== '.') parts.push(seg);
  }
  return parts.join('/');
}

function blockText(b: Block): string {
  switch (b.kind) {
    case 'heading':
    case 'para':
    case 'quote':
      return plain(b.text);
    case 'code':
      return b.text;
    case 'list':
      return b.items
        .flatMap((it) => [it.text, ...it.children.map((c) => c.text)])
        .map(plain)
        .join(' ');
    case 'table':
      return [b.head, ...b.rows].map((r) => r.map(plain).join(' ')).join(' ');
    default:
      return '';
  }
}

function sectionsOf(title: string, blocks: Block[]): HelpSection[] {
  const out: HelpSection[] = [{ anchor: '', heading: title, level: 1, text: '' }];
  for (const b of blocks) {
    if (b.kind === 'heading' && b.level > 1)
      out.push({ anchor: b.id, heading: plain(b.text), level: b.level, text: '' });
    else if (b.kind !== 'heading') out.at(-1)!.text += ` ${blockText(b)}`;
  }
  return out.map((s) => ({ ...s, text: s.text.replace(/\s+/g, ' ').trim() }));
}

export function buildGuide(raw: Record<string, string>): HelpPage[] {
  const pages = new Map<string, HelpPage>();
  for (const [path, source] of Object.entries(raw)) {
    const id = idOf(path);
    const blocks = parseMarkdown(source);
    const h1 = blocks.find((b) => b.kind === 'heading' && b.level === 1);
    const title = h1 && h1.kind === 'heading' ? plain(h1.text) : id;
    pages.set(id, { id, title, blocks, sections: sectionsOf(title, blocks) });
  }
  // The README's links set the order; pages it doesn't link come after, by name.
  const order: string[] = [];
  const home = pages.get(GUIDE_HOME);
  if (home) {
    order.push(GUIDE_HOME);
    const src = raw[Object.keys(raw).find((p) => idOf(p) === GUIDE_HOME)!] ?? '';
    for (const m of src.matchAll(/\]\(([^)#\s]+\.md)(?:#[^)]*)?\)/g)) {
      const id = resolvePage(GUIDE_HOME, m[1]!);
      if (pages.has(id) && !order.includes(id)) order.push(id);
    }
  }
  for (const id of [...pages.keys()].sort()) if (!order.includes(id)) order.push(id);
  return order.map((id) => pages.get(id)!);
}

/** Every page of the guide bundled with this build, in the README's order. */
export const GUIDE: HelpPage[] = buildGuide(RAW);

export const guidePage = (id: string) => GUIDE.find((p) => p.id === id);

export interface HelpHit {
  page: HelpPage;
  section: HelpSection;
  /** A short piece of the section's text around the first word found. */
  snippet: string;
}

/** Sections whose heading or text has every word of the query; heading matches first. */
export function searchGuide(query: string, pages: HelpPage[] = GUIDE, limit = 30): HelpHit[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const hits: (HelpHit & { score: number })[] = [];
  for (const page of pages)
    for (const section of page.sections) {
      const head = section.heading.toLowerCase();
      const body = section.text.toLowerCase();
      if (!words.every((w) => head.includes(w) || body.includes(w))) continue;
      const score = words.filter((w) => head.includes(w)).length;
      const at = Math.max(
        0,
        ...words
          .map((w) => body.indexOf(w))
          .filter((n) => n >= 0)
          .slice(0, 1),
      );
      const start = Math.max(0, at - 50);
      const snippet = `${start ? '…' : ''}${section.text.slice(start, start + 160).trim()}${
        section.text.length > start + 160 ? '…' : ''
      }`;
      hits.push({ page, section, snippet, score });
    }
  return hits
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map(({ score: _score, ...h }) => h);
}
