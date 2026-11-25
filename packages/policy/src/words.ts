/**
 * Shell words as patterns. A pattern keeps bash's own escaping: a backslash makes the next
 * character literal, so quoted text is stored with its special characters escaped. That lets
 * one string say both what the word is and which parts bash expands (braces, globs, `~`).
 */

/** One word of a command (an argument, a redirect target). */
export interface Word {
  /** The word as written. */
  raw: string;
  /** The value bash passes, when it is known before running: no expansion of any kind. */
  value?: string;
  /**
   * The word after brace expansion, as patterns (escaped; glob characters still live).
   * Undefined when the word is built at runtime (variables, substitutions, sequences).
   */
  forms?: string[];
  /** Some form has an unquoted `*`, `?` or `[`. */
  glob: boolean;
}

const SPECIAL = new Set(['\\', '*', '?', '[', ']', '{', '}', ',', '~']);
const MAX_FORMS = 64;

/** Escapes text that was quoted, so none of it expands. */
export const escapePattern = (text: string) => [...text].map((c) => (SPECIAL.has(c) ? `\\${c}` : c)).join('');

/** Removes the escaping: the literal text a pattern stands for. */
export const unescapePattern = (p: string) => p.replace(/\\(.)/gs, '$1');

/** True when the pattern has an unescaped glob character. */
export function hasGlob(p: string): boolean {
  for (let i = 0; i < p.length; i++) {
    const c = p[i];
    if (c === '\\') i++;
    else if (c === '*' || c === '?' || c === '[') return true;
  }
  return false;
}

/** Index of the brace that closes the one at `open`, or -1. */
function closing(p: string, open: number): number {
  let depth = 0;
  for (let i = open; i < p.length; i++) {
    const c = p[i];
    if (c === '\\') i++;
    else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return i;
  }
  return -1;
}

/** Top-level comma positions inside `p[from..to)`. */
function commas(p: string, from: number, to: number): number[] {
  const out: number[] = [];
  let depth = 0;
  for (let i = from; i < to; i++) {
    const c = p[i];
    if (c === '\\') i++;
    else if (c === '{') depth++;
    else if (c === '}') depth--;
    else if (c === ',' && depth === 0) out.push(i);
  }
  return out;
}

/**
 * Brace expansion on a pattern, as bash does it for comma lists. Returns undefined for forms
 * this doesn't model (`{1..9}` sequences) or for too many results.
 */
export function expandBraces(p: string): string[] | undefined {
  for (let i = 0; i < p.length; i++) {
    const c = p[i];
    if (c === '\\') {
      i++;
      continue;
    }
    if (c !== '{') continue;
    const end = closing(p, i);
    if (end < 0) return [p];
    const inner = p.slice(i + 1, end);
    const cs = commas(p, i + 1, end);
    if (!cs.length) {
      // `{a..z}` is a sequence; `{}` and `{x}` stay literal.
      if (/^[^\\]*\.\.[^\\]*$/.test(inner)) return undefined;
      const rest = expandBraces(p.slice(end + 1));
      return rest?.map((r) => p.slice(0, end + 1) + r);
    }
    const parts: string[] = [];
    let from = i + 1;
    for (const at of [...cs, end]) {
      parts.push(p.slice(from, at));
      from = at + 1;
    }
    const out: string[] = [];
    for (const part of parts) {
      const sub = expandBraces(p.slice(0, i) + part + p.slice(end + 1));
      if (!sub) return undefined;
      out.push(...sub);
      if (out.length > MAX_FORMS) return undefined;
    }
    // Bash drops words that expand to nothing.
    return out.filter((w) => w !== '');
  }
  return [p];
}

/** Builds a word from its pattern. `pattern` undefined means built at runtime. */
export function wordOf(raw: string, pattern: string | undefined): Word {
  if (pattern === undefined) return { raw, glob: false };
  const forms = expandBraces(pattern);
  if (!forms) return { raw, glob: false };
  // `~user`, `~+` and `~-` depend on the machine; only `~` and `~/…` are modelled.
  if (forms.some((f) => /^~[^/]/.test(f))) return { raw, glob: false };
  const glob = forms.some(hasGlob);
  const word: Word = { raw, forms, glob };
  if (!glob && forms.length === 1) word.value = unescapePattern(forms[0]!);
  return word;
}

/** A literal word (for words made by the parser itself, like an unwrapped launcher's argv). */
export const literalWord = (value: string): Word => ({
  raw: value,
  value,
  forms: [escapePattern(value)],
  glob: false,
});

/** A word whose value is only known at runtime. */
export const runtimeWord = (raw: string): Word => ({ raw, glob: false });

/**
 * The literal leading folder of a pattern: every path segment before the first one with a
 * glob character. `src/*.ts` → `src`, `*.ts` → ``, `/a/b` → `/a/b`.
 */
export function staticPrefix(p: string): string {
  const segments = p.split('/');
  const out: string[] = [];
  for (const s of segments) {
    if (hasGlob(s)) break;
    out.push(s);
  }
  return unescapePattern(out.join('/'));
}

/** The pattern's segments after the static prefix contain `..`, so a match may climb out. */
export const climbsAfterGlob = (p: string) => {
  const segments = p.split('/');
  const first = segments.findIndex(hasGlob);
  return first >= 0 && segments.slice(first).some((s) => unescapePattern(s) === '..');
};

/** A regular expression matching one path segment against a glob segment. */
export function segmentRegex(segment: string): RegExp {
  let out = '';
  for (let i = 0; i < segment.length; i++) {
    const c = segment[i]!;
    if (c === '\\') {
      out += escapeRe(segment[++i] ?? '');
    } else if (c === '*') out += '[^/]*';
    else if (c === '?') out += '[^/]';
    else if (c === '[') {
      const end = segment.indexOf(']', i + 2);
      if (end < 0) out += '\\[';
      else {
        let set = segment.slice(i + 1, end);
        if (set.startsWith('!')) set = '^' + set.slice(1);
        out += `[${set.replace(/\\/g, '\\\\')}]`;
        i = end;
      }
    } else out += escapeRe(c);
  }
  // Globs don't match dot files unless the segment starts with a dot; macOS paths are
  // usually case-insensitive, so match without case to stay on the safe side.
  return new RegExp(`^${out}$`, 'i');
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');

/**
 * Could the glob pattern (absolute) name `target` or something inside it, or (with
 * `ancestors`) a folder that holds it? Compares segment by segment; `**` matches anything
 * below. Dot files are matched too, which only errs toward caution.
 */
export function globMayTouch(pattern: string, target: string, ancestors = false): boolean {
  const ps = pattern.split('/').filter((s) => s !== '');
  const ts = target.split('/').filter((s) => s !== '');
  if (ps.length < ts.length && !ancestors && !ps.includes('**')) return false;
  const n = Math.min(ps.length, ts.length);
  for (let i = 0; i < n; i++) {
    const seg = ps[i]!;
    if (seg === '**') return true;
    if (!segmentRegex(seg).test(ts[i]!)) return false;
  }
  return true;
}
