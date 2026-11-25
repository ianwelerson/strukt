/**
 * The user guide's markdown, parsed into blocks the Help view draws as React elements. It covers
 * what docs/user/ uses: headings, paragraphs, lists (one level of nesting), fenced code, tables,
 * quotes and rules. HTML is never rendered: comments are dropped and any other tag stays text.
 */

export interface ListItem {
  text: string;
  children: ListItem[];
}

export type Block =
  | { kind: 'heading'; level: number; text: string; id: string }
  | { kind: 'para'; text: string }
  | { kind: 'list'; ordered: boolean; start: number; items: ListItem[] }
  | { kind: 'code'; lang: string; text: string }
  | { kind: 'table'; head: string[]; rows: string[][] }
  | { kind: 'quote'; text: string }
  | { kind: 'rule' };

/** A heading's anchor, the same way the docs' link check and GitHub make them. */
export const slug = (heading: string) =>
  heading
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, '')
    .trim()
    .replace(/\s/g, '-');

/** Heading text without its inline marks, for anchors, the contents and search. */
export const plain = (text: string) =>
  text
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/\[([^\]]+)\]\([^)\s]+\)/g, '$1');

const BULLET = /^(\s*)([-*]|(\d+)\.)\s+(.*)$/;
const cells = (row: string) =>
  row
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split(/(?<!\\)\|/)
    .map((c) => c.trim().replace(/\\\|/g, '|'));

export function parseMarkdown(source: string): Block[] {
  const lines = source
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/\r\n/g, '\n')
    .split('\n');
  const blocks: Block[] = [];
  let i = 0;
  const at = (n: number) => lines[n] ?? '';
  while (i < lines.length) {
    const line = at(i);
    if (!line.trim()) {
      i++;
      continue;
    }
    const fence = /^\s*```(\S*)/.exec(line);
    if (fence) {
      const body: string[] = [];
      i++;
      while (i < lines.length && !/^\s*```/.test(at(i))) body.push(at(i++));
      i++;
      blocks.push({ kind: 'code', lang: fence[1] ?? '', text: body.join('\n') });
      continue;
    }
    const heading = /^(#{1,6})\s+(.+?)\s*#*$/.exec(line);
    if (heading) {
      const text = heading[2]!;
      blocks.push({ kind: 'heading', level: heading[1]!.length, text, id: slug(plain(text)) });
      i++;
      continue;
    }
    if (/^\s*(---+|\*\*\*+)\s*$/.test(line)) {
      blocks.push({ kind: 'rule' });
      i++;
      continue;
    }
    if (line.trimStart().startsWith('|') && /^\s*\|?[\s:|-]+\|[\s:|-]*$/.test(at(i + 1))) {
      const head = cells(line);
      const rows: string[][] = [];
      i += 2;
      while (i < lines.length && at(i).trimStart().startsWith('|')) rows.push(cells(at(i++)));
      blocks.push({ kind: 'table', head, rows });
      continue;
    }
    if (line.startsWith('>')) {
      const body: string[] = [];
      while (i < lines.length && at(i).startsWith('>')) body.push(at(i++).replace(/^>\s?/, ''));
      blocks.push({ kind: 'quote', text: body.join(' ') });
      continue;
    }
    const first = BULLET.exec(line);
    if (first) {
      const ordered = first[3] !== undefined;
      const base = first[1]!.length;
      const items: ListItem[] = [];
      while (i < lines.length) {
        const l = at(i);
        const m = BULLET.exec(l);
        const sameKind = (x: RegExpExecArray | null) => x !== null && (x[3] !== undefined) === ordered;
        if (m && m[1]!.length <= base + 1) {
          if (!sameKind(m)) break;
          items.push({ text: m[4]!, children: [] });
        } else if (m && items.length) {
          items.at(-1)!.children.push({ text: m[4]!, children: [] });
        } else if (l.trim() && /^\s+/.test(l) && items.length) {
          // A wrapped line belongs to the last item (or its last child).
          const last = items.at(-1)!;
          const target = last.children.at(-1) ?? last;
          target.text += ` ${l.trim()}`;
        } else if (!l.trim() && sameKind(BULLET.exec(at(i + 1)))) {
          // A blank line between items keeps the list going.
        } else break;
        i++;
      }
      blocks.push({ kind: 'list', ordered, start: ordered ? Number(first[3]) : 1, items });
      continue;
    }
    const body: string[] = [];
    while (
      i < lines.length &&
      at(i).trim() &&
      !/^(#{1,6})\s/.test(at(i)) &&
      !/^\s*```/.test(at(i)) &&
      !BULLET.test(at(i)) &&
      !at(i).startsWith('>')
    )
      body.push(at(i++).trim());
    blocks.push({ kind: 'para', text: body.join(' ') });
  }
  return blocks;
}

/** One part of a line of text: plain text, code, bold, italic or a link. */
export type Inline =
  | { kind: 'text'; text: string }
  | { kind: 'code'; text: string }
  | { kind: 'bold'; parts: Inline[] }
  | { kind: 'italic'; parts: Inline[] }
  | { kind: 'link'; href: string; parts: Inline[] };

export function parseInline(text: string): Inline[] {
  const out: Inline[] = [];
  const re = /`([^`]+)`|\*\*(.+?)\*\*|(?<![\w*])\*([^*\s][^*]*?)\*(?![\w*])|\[([^\]]+)\]\(([^)\s]+)\)/g;
  let last = 0;
  for (const m of text.matchAll(re)) {
    if (m.index > last) out.push({ kind: 'text', text: text.slice(last, m.index) });
    if (m[1] !== undefined) out.push({ kind: 'code', text: m[1] });
    else if (m[2] !== undefined) out.push({ kind: 'bold', parts: parseInline(m[2]) });
    else if (m[3] !== undefined) out.push({ kind: 'italic', parts: parseInline(m[3]) });
    else out.push({ kind: 'link', href: m[5]!, parts: parseInline(m[4]!) });
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push({ kind: 'text', text: text.slice(last) });
  return out;
}
