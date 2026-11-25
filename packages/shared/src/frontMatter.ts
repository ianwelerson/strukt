/**
 * Front matter (`---` YAML `---`) at the top of a Markdown file: slash commands and skills.
 * Read with a real YAML parser, so quoted, folded and multi-line values come out right. Files
 * people write by hand are often not quite YAML (`argument-hint: [file] [line]`): when the block
 * as a whole doesn't parse, each top-level key is read on its own and a key that still doesn't
 * parse keeps its text as written.
 */
import { parse, parseDocument } from 'yaml';

export interface FrontMatter {
  /** The top-level keys, as YAML values (strings, numbers, lists…). */
  data: Record<string, unknown>;
  /** The text after the front matter. */
  body: string;
}

const BLOCK = /^\uFEFF?---[ \t]*\r?\n(?:([\s\S]*?)\r?\n)?---[ \t]*(?:\r?\n|$)/;

const isRecord = (v: unknown): v is Record<string, unknown> =>
  Boolean(v) && typeof v === 'object' && !Array.isArray(v);

function lenient(front: string): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  // Top-level entries: a line that starts with a key, and the indented lines under it.
  const entries: string[] = [];
  for (const line of front.split(/\r?\n/)) {
    if (/^[^\s#][^:]*:/.test(line)) entries.push(line);
    else if (entries.length) entries[entries.length - 1] += `\n${line}`;
  }
  for (const entry of entries) {
    const doc = parseDocument(entry);
    const value: unknown = doc.errors.length ? undefined : doc.toJS();
    if (isRecord(value)) {
      Object.assign(out, value);
      continue;
    }
    const m = /^([^:]+):[ \t]*([\s\S]*)$/.exec(entry);
    if (m) out[m[1]!.trim()] = m[2]!.trim().replace(/^(["'])([\s\S]*)\1$/, '$2');
  }
  return out;
}

/** Splits a file into its front matter and body. A file without front matter has no data. */
export function readFrontMatter(text: string): FrontMatter {
  const m = BLOCK.exec(text);
  if (!m) return { data: {}, body: text.replace(/^\uFEFF/, '') };
  const front = m[1] ?? '';
  const body = text.slice(m[0].length);
  let data: Record<string, unknown>;
  try {
    const parsed: unknown = parse(front);
    data = isRecord(parsed) ? parsed : {};
  } catch {
    data = lenient(front);
  }
  return { data, body };
}

/**
 * A front matter value as one line of text: strings trimmed, numbers and booleans as written,
 * a list as `[a] [b]` (what `argument-hint: [a] [b]` meant). Undefined when it's empty or isn't text.
 */
export function frontMatterText(value: unknown): string | undefined {
  if (typeof value === 'string') return value.trim() || undefined;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (Array.isArray(value) && value.every((x) => typeof x === 'string' || typeof x === 'number'))
    return value.length ? value.map((x) => `[${x}]`).join(' ') : undefined;
  return undefined;
}
