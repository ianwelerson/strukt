/**
 * Atlassian Document Format (ADF), the JSON Jira Cloud's REST API v3 uses for descriptions and
 * comments, to and from the markdown Strukt shows and writes.
 *
 * Structure: https://developer.atlassian.com/cloud/jira/platform/apis/document/structure/
 * A document is `{ type: 'doc', version: 1, content: [block nodes] }`. Block nodes hold inline
 * nodes (`text` with marks, `hardBreak`, `mention`, `emoji`, `inlineCard`, `status`, `date`).
 *
 * Reading covers the nodes people write in Jira. A node it doesn't know is read for the text
 * inside it, so nothing written there is lost. Writing covers the markdown Strukt writes:
 * paragraphs, headings, lists, code blocks, quotes, rules, and bold, italic, code, strike and
 * links inline.
 */

export interface AdfMark {
  type: string;
  attrs?: Record<string, unknown>;
}

export interface AdfNode {
  type: string;
  text?: string;
  attrs?: Record<string, unknown>;
  marks?: AdfMark[];
  content?: AdfNode[];
}

export interface AdfDoc extends AdfNode {
  type: 'doc';
  version: 1;
  content: AdfNode[];
}

// ---------------------------------------------------------------------------------------------
// ADF to markdown

const str = (v: unknown): string => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '');

/** One text node with its marks as markdown. Code wins over other marks, as in markdown. */
function markText(node: AdfNode): string {
  const text = node.text ?? '';
  if (!text) return '';
  const marks = node.marks ?? [];
  if (marks.some((m) => m.type === 'code'))
    return text.includes('`') ? '`` ' + text + ' ``' : '`' + text + '`';
  let out = text;
  for (const m of marks) {
    if (m.type === 'strong') out = `**${out}**`;
    else if (m.type === 'em') out = `*${out}*`;
    else if (m.type === 'strike') out = `~~${out}~~`;
  }
  const link = marks.find((m) => m.type === 'link');
  const href = str(link?.attrs?.href);
  return href ? `[${out}](${href})` : out;
}

function inline(nodes: AdfNode[] | undefined): string {
  return (nodes ?? [])
    .map((n) => {
      switch (n.type) {
        case 'text':
          return markText(n);
        case 'hardBreak':
          return '\n';
        case 'mention': {
          const name = str(n.attrs?.text).replace(/^@/, '');
          return name ? `@${name}` : '@someone';
        }
        case 'emoji':
          return str(n.attrs?.text) || str(n.attrs?.shortName);
        case 'inlineCard':
        case 'blockCard':
          return str(n.attrs?.url);
        case 'status':
          return str(n.attrs?.text) ? `[${str(n.attrs?.text)}]` : '';
        case 'date': {
          const ms = Number(n.attrs?.timestamp);
          return Number.isFinite(ms) ? new Date(ms).toISOString().slice(0, 10) : '';
        }
        default:
          return n.content ? inline(n.content) : str(n.text);
      }
    })
    .join('');
}

const indent = (text: string, by: string): string =>
  text
    .split('\n')
    .map((l, i) => (i === 0 || !l ? l : by + l))
    .join('\n');

function list(node: AdfNode, ordered: boolean): string {
  const start = Number(node.attrs?.order ?? 1) || 1;
  return (node.content ?? [])
    .map((item, i) => {
      const marker = ordered ? `${start + i}. ` : '- ';
      const body = blocks(item.content ?? []);
      return marker + indent(body, ' '.repeat(marker.length));
    })
    .join('\n');
}

function table(node: AdfNode): string {
  const rows = (node.content ?? []).map((row) =>
    (row.content ?? []).map((cell) =>
      blocks(cell.content ?? [])
        .replace(/\n+/g, ' ')
        .replace(/\|/g, '\\|'),
    ),
  );
  if (!rows.length) return '';
  const width = Math.max(...rows.map((r) => r.length));
  const line = (r: string[]) => `| ${Array.from({ length: width }, (_, i) => r[i] ?? '').join(' | ')} |`;
  const [head, ...rest] = rows;
  return [line(head!), `|${' --- |'.repeat(width)}`, ...rest.map(line)].join('\n');
}

function block(node: AdfNode): string {
  switch (node.type) {
    case 'paragraph':
      return inline(node.content);
    case 'heading': {
      const level = Math.min(6, Math.max(1, Number(node.attrs?.level) || 1));
      return `${'#'.repeat(level)} ${inline(node.content)}`;
    }
    case 'bulletList':
      return list(node, false);
    case 'orderedList':
      return list(node, true);
    case 'taskList':
      return (node.content ?? [])
        .map((t) => `- [${t.attrs?.state === 'DONE' ? 'x' : ' '}] ${inline(t.content)}`)
        .join('\n');
    case 'codeBlock': {
      const lang = str(node.attrs?.language);
      return '```' + lang + '\n' + (node.content ?? []).map((t) => t.text ?? '').join('') + '\n```';
    }
    case 'blockquote':
    case 'panel':
      return blocks(node.content ?? [])
        .split('\n')
        .map((l) => (l ? `> ${l}` : '>'))
        .join('\n');
    case 'rule':
      return '---';
    case 'table':
      return table(node);
    case 'mediaSingle':
    case 'mediaGroup':
    case 'media':
      return '';
    default:
      // A block it doesn't know (an expand, an extension): its text, as paragraphs.
      if (node.content?.some((c) => c.type === 'text' || c.type === 'hardBreak')) return inline(node.content);
      return blocks(node.content ?? []);
  }
}

function blocks(nodes: AdfNode[]): string {
  return nodes
    .map(block)
    .filter((b) => b.trim() !== '')
    .join('\n\n');
}

/**
 * Markdown from an ADF document. Jira sends null for an empty description, and a plain string
 * from some older fields: both are taken as they are.
 */
export function adfToMarkdown(doc: unknown): string {
  if (doc === null || doc === undefined) return '';
  if (typeof doc === 'string') return doc;
  if (typeof doc !== 'object') return '';
  const node = doc as AdfNode;
  return (node.type === 'doc' ? blocks(node.content ?? []) : block(node)).trim();
}

// ---------------------------------------------------------------------------------------------
// Markdown to ADF

const text = (value: string, marks: AdfMark[] = []): AdfNode =>
  marks.length ? { type: 'text', text: value, marks } : { type: 'text', text: value };

/** Inline patterns, tried at each position; the earliest match wins. */
const INLINE: { re: RegExp; make: (m: RegExpExecArray, marks: AdfMark[]) => AdfNode[] }[] = [
  { re: /`([^`\n]+)`/, make: (m, marks) => [text(m[1]!, [...marks, { type: 'code' }])] },
  {
    re: /\[([^\]\n]+)\]\((https?:\/\/[^)\s]+|mailto:[^)\s]+)\)/,
    make: (m, marks) => parseInline(m[1]!, [...marks, { type: 'link', attrs: { href: m[2]! } }]),
  },
  { re: /\*\*(?=\S)([^\n]+?)\*\*/, make: (m, marks) => parseInline(m[1]!, [...marks, { type: 'strong' }]) },
  { re: /__(?=\S)([^\n]+?)__/, make: (m, marks) => parseInline(m[1]!, [...marks, { type: 'strong' }]) },
  { re: /~~(?=\S)([^\n]+?)~~/, make: (m, marks) => parseInline(m[1]!, [...marks, { type: 'strike' }]) },
  {
    re: /(?<![\w*])\*(?=[^\s*])([^*\n]+?)\*(?![\w*])/,
    make: (m, marks) => parseInline(m[1]!, [...marks, { type: 'em' }]),
  },
  {
    re: /(?<![\w_])_(?=[^\s_])([^_\n]+?)_(?![\w_])/,
    make: (m, marks) => parseInline(m[1]!, [...marks, { type: 'em' }]),
  },
];

/** Inline markdown as text nodes with marks. Line breaks inside a paragraph become hardBreaks. */
export function parseInline(source: string, marks: AdfMark[] = []): AdfNode[] {
  const out: AdfNode[] = [];
  const push = (plain: string) => {
    const lines = plain.split('\n');
    lines.forEach((line, i) => {
      if (i > 0) out.push({ type: 'hardBreak' });
      if (line) out.push(text(line, marks));
    });
  };
  let rest = source;
  while (rest) {
    let best: { at: number; match: RegExpExecArray; rule: (typeof INLINE)[number] } | null = null;
    for (const rule of INLINE) {
      const match = rule.re.exec(rest);
      if (match && (!best || match.index < best.at)) best = { at: match.index, match, rule };
    }
    if (!best) {
      push(rest);
      break;
    }
    push(rest.slice(0, best.at));
    out.push(...best.rule.make(best.match, marks));
    rest = rest.slice(best.at + best.match[0].length);
  }
  return out;
}

const paragraph = (source: string): AdfNode => {
  const content = parseInline(source);
  return content.length ? { type: 'paragraph', content } : { type: 'paragraph' };
};

const BULLET = /^(\s*)[-*+]\s+(.*)$/;
const ORDERED = /^(\s*)(\d{1,9})[.)]\s+(.*)$/;
const FENCE = /^\s*(```|~~~)\s*([\w+#.-]*)\s*$/;
const HEADING = /^(#{1,6})\s+(.*?)\s*#*\s*$/;
const RULE = /^\s*([-*_])(\s*\1){2,}\s*$/;
const QUOTE = /^\s*>\s?(.*)$/;

/** A list starting at `lines[i]`: its items, each with the lines indented under it. */
function parseList(lines: string[], i: number): { node: AdfNode; next: number } {
  const first = lines[i]!;
  const ordered = ORDERED.test(first) && !BULLET.test(first);
  const pattern = ordered ? ORDERED : BULLET;
  const baseIndent = (pattern.exec(first)![1] ?? '').length;
  const items: string[][] = [];
  let j = i;
  for (; j < lines.length; j++) {
    const line = lines[j]!;
    const m = pattern.exec(line);
    if (m && (m[1] ?? '').length === baseIndent) {
      items.push([ordered ? m[3]! : m[2]!]);
      continue;
    }
    // A line indented under the item, or a blank line followed by one, belongs to it.
    const indented = /^\s+\S/.test(line) && line.search(/\S/) > baseIndent;
    if (indented && items.length) {
      items.at(-1)!.push(line.slice(Math.min(line.search(/\S/), baseIndent + 2)));
      continue;
    }
    if (!line.trim() && items.length && j + 1 < lines.length) {
      const after = lines[j + 1]!;
      const am = pattern.exec(after);
      if ((am && (am[1] ?? '').length === baseIndent) || after.search(/\S/) > baseIndent) {
        items.at(-1)!.push('');
        continue;
      }
    }
    break;
  }
  const start = ordered ? Number(ORDERED.exec(first)![2]) : 1;
  return {
    node: {
      type: ordered ? 'orderedList' : 'bulletList',
      ...(ordered && start !== 1 ? { attrs: { order: start } } : {}),
      content: items.map((body) => ({ type: 'listItem', content: parseBlocks(body.join('\n')) })),
    },
    next: j,
  };
}

function parseBlocks(source: string): AdfNode[] {
  const lines = source.replace(/\r\n?/g, '\n').split('\n');
  const out: AdfNode[] = [];
  let para: string[] = [];
  const flush = () => {
    if (para.length) out.push(paragraph(para.join('\n')));
    para = [];
  };
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (!line.trim()) {
      flush();
      i++;
      continue;
    }
    const fence = FENCE.exec(line);
    if (fence) {
      flush();
      const body: string[] = [];
      let j = i + 1;
      while (j < lines.length && !new RegExp(`^\\s*${fence[1]}\\s*$`).test(lines[j]!)) body.push(lines[j++]!);
      out.push({
        type: 'codeBlock',
        ...(fence[2] ? { attrs: { language: fence[2] } } : {}),
        ...(body.length ? { content: [text(body.join('\n'))] } : {}),
      });
      i = j + 1;
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      flush();
      const content = parseInline(heading[2]!);
      out.push({
        type: 'heading',
        attrs: { level: heading[1]!.length },
        ...(content.length ? { content } : {}),
      });
      i++;
      continue;
    }
    if (RULE.test(line) && !para.length) {
      out.push({ type: 'rule' });
      i++;
      continue;
    }
    if (BULLET.test(line) || ORDERED.test(line)) {
      flush();
      const { node, next } = parseList(lines, i);
      out.push(node);
      i = next;
      continue;
    }
    if (QUOTE.test(line)) {
      flush();
      const quoted: string[] = [];
      while (i < lines.length && QUOTE.test(lines[i]!)) quoted.push(QUOTE.exec(lines[i++]!)![1]!);
      const content = parseBlocks(quoted.join('\n'));
      out.push({ type: 'blockquote', content: content.length ? content : [{ type: 'paragraph' }] });
      continue;
    }
    para.push(line);
    i++;
  }
  flush();
  return out;
}

/** An ADF document from markdown. Empty markdown is a document with one empty paragraph. */
export function markdownToAdf(markdown: string): AdfDoc {
  const content = parseBlocks(markdown.trim());
  return { type: 'doc', version: 1, content: content.length ? content : [{ type: 'paragraph' }] };
}
