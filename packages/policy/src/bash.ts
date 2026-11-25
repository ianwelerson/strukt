import { createRequire } from 'node:module';
import path from 'node:path';
import { Language, Parser, type Node } from 'web-tree-sitter';
import { unwrapLauncher } from './launchers';
import { escapePattern, wordOf, type Word } from './words';

/** One simple command found anywhere in a bash script. */
export interface SimpleCommand {
  /** Command name, or undefined when it is built at runtime (e.g. `$cmd`). */
  name?: string;
  /** Arguments after the name. `undefined` marks one that isn't a plain literal. */
  args: (string | undefined)[];
  /** The same arguments as words: their patterns, brace forms and globs. */
  words: Word[];
  /** Files written by redirections (`>`, `>>`, `&>`, `<>`). */
  writes: Word[];
  /** Files read by redirections (`<`, `<>`). */
  reads: Word[];
  /** Variable assignments on this command or from export/declare: NAME=value. */
  assigns: string[];
  /** Variables unset (`unset X`, `env -u X`). */
  unsets: string[];
  /** True when nested inside `bash -c`, `sh -c` or `eval`. */
  nested: boolean;
  /** Set when this command was found inside a launcher (`env`, `xargs`, `find -exec`…). */
  via?: string;
  /** This command starts another one (it's a launcher), shown as its own entry. */
  launches?: boolean;
  /** A launcher whose inner command couldn't be worked out. */
  unresolved?: boolean;
  /**
   * Runs code the parser can't see: `stdin` for a shell fed by a pipe, heredoc, herestring
   * or nothing; `file` for a script file (`bash x.sh`, `source x`).
   */
  runs?: 'stdin' | 'file';
  text: string;
}

export interface ParsedScript {
  commands: SimpleCommand[];
  /** Syntax errors, or runtime-built code passed to a shell or eval. */
  opaque: boolean;
}

let parser: Parser | undefined;

/** Loads tree-sitter and the bash grammar (WebAssembly) once. */
export async function initBash(): Promise<void> {
  if (parser) return;
  await Parser.init();
  const req = createRequire(import.meta.url);
  const wasm = path.join(path.dirname(req.resolve('tree-sitter-bash/package.json')), 'tree-sitter-bash.wasm');
  const lang = await Language.load(wasm);
  parser = new Parser();
  parser.setLanguage(lang);
}

export const SHELLS = new Set(['bash', 'sh', 'zsh', 'dash', 'ksh', 'fish', 'csh', 'tcsh']);

/** Deeper nesting than this is refused as opaque rather than risk the stack. */
const MAX_DEPTH = 200;

interface State {
  opaque: boolean;
  /** `$HOME` can be read as `~`: the script never assigns HOME. */
  homeStable: boolean;
  depth: number;
}

/**
 * A word's pattern (see words.ts), or undefined when any part is computed at runtime.
 * `atStart` allows `$HOME` at the very start of a word, read as `~`.
 */
function patternOf(node: Node | null, state: State, atStart = true): string | undefined {
  if (!node) return undefined;
  switch (node.type) {
    case 'word':
    case 'number':
      return node.text;
    case 'command_name':
      return node.namedChildCount ? patternOf(node.namedChild(0), state, atStart) : node.text;
    case 'variable_name':
      return node.text;
    case 'raw_string':
      return escapePattern(node.text.slice(1, -1));
    case 'string': {
      let out = '';
      for (const c of node.namedChildren) {
        if (!c) continue;
        if (c.type === 'string_content') out += escapePattern(c.text.replace(/\\(["\\$`])/g, '$1'));
        else {
          const home = homeExpansion(c, state, atStart && out === '');
          if (home === undefined) return undefined;
          out += home;
        }
      }
      return out;
    }
    case 'simple_expansion':
    case 'expansion':
      return homeExpansion(node, state, atStart);
    case 'concatenation': {
      let out = '';
      for (const c of node.namedChildren) {
        const part = patternOf(c, state, atStart && out === '');
        if (part === undefined) return undefined;
        out += part;
      }
      return out;
    }
    default:
      // ansi_c_string, brace_expression (sequences), substitutions, arithmetic…
      return undefined;
  }
}

/** `$HOME` / `${HOME}` at the start of a word, when nothing in the script changes HOME. */
function homeExpansion(node: Node, state: State, atStart: boolean): string | undefined {
  if (!atStart || !state.homeStable) return undefined;
  if (node.type === 'simple_expansion' || node.type === 'expansion') {
    const inner = node.namedChildren;
    if (inner.length === 1 && inner[0]?.type === 'variable_name' && inner[0].text === 'HOME') {
      const ok = node.type === 'simple_expansion' ? node.text === '$HOME' : node.text === '${HOME}';
      if (ok) return '~';
    }
  }
  return undefined;
}

function wordFrom(node: Node | null, state: State): Word {
  return wordOf(node?.text ?? '', patternOf(node, state));
}

/** Builds a command record. Exported for the launcher unwrapping. */
export function makeCommand(
  nameWord: Word | undefined,
  words: Word[],
  extra: Partial<SimpleCommand> & { nested: boolean; text: string },
): SimpleCommand {
  return {
    name: nameWord?.value,
    args: words.map((w) => w.value),
    words,
    writes: [],
    reads: [],
    assigns: [],
    unsets: [],
    ...extra,
  };
}

function walk(node: Node, out: SimpleCommand[], state: State, nested: boolean): void {
  if (node.type === 'ERROR' || node.isMissing) state.opaque = true;
  if (++state.depth > MAX_DEPTH) {
    state.opaque = true;
    state.depth--;
    return;
  }

  if (node.type === 'command') {
    const nameNode = node.childForFieldName('name');
    const nameWord = nameNode ? wordFrom(nameNode, state) : undefined;
    const words: Word[] = [];
    const cmd = makeCommand(nameWord, words, { nested, text: node.text });
    for (const child of node.namedChildren) {
      if (!child || child.id === nameNode?.id) continue;
      if (child.type === 'variable_assignment') cmd.assigns.push(child.text);
      else if (child.type === 'file_redirect') collectRedirect(child, cmd, state);
      else if (child.type === 'herestring_redirect' || child.type === 'heredoc_redirect') continue;
      else words.push(wordFrom(child, state));
    }
    cmd.args = words.map((w) => w.value);
    if (!cmd.name && nameNode) state.opaque = true;
    if (cmd.name === 'env') cmd.unsets.push(...envUnsets(cmd.args));
    addCommand(cmd, out, state, nested);
  } else if (node.type === 'declaration_command') {
    const kw = node.child(0)?.text;
    const assigns: string[] = [];
    const words: Word[] = [];
    for (const c of node.namedChildren) {
      if (!c) continue;
      if (c.type === 'variable_assignment') assigns.push(c.text);
      else words.push(wordFrom(c, state));
    }
    // `export NAME` (no value) also marks NAME for the environment.
    for (const w of words) if (w.value && /^[A-Za-z_]\w*$/.test(w.value)) assigns.push(w.value);
    out.push(makeCommand(wordOf(kw ?? '', kw), words, { nested, text: node.text, assigns }));
  } else if (node.type === 'unset_command') {
    const words = node.namedChildren.filter((c) => c).map((c) => wordFrom(c, state));
    const unsets = words.map((w) => w.value).filter((x): x is string => x !== undefined);
    out.push(makeCommand(wordOf('unset', 'unset'), words, { nested, text: node.text, unsets }));
  } else if (node.type === 'file_redirect' && node.parent?.type !== 'command') {
    // Redirects on a statement (`{ …; } > f`, `cat <<E > f`) at any depth.
    const cmd = makeCommand(wordOf('<redirect>', escapePattern('<redirect>')), [], {
      nested,
      text: node.text,
    });
    collectRedirect(node, cmd, state);
    if (cmd.writes.length || cmd.reads.length) out.push(cmd);
  }

  for (const child of node.namedChildren) if (child) walk(child, out, state, nested);
  state.depth--;
}

/** Adds a command, then whatever it launches, then any code it runs. */
function addCommand(cmd: SimpleCommand, out: SimpleCommand[], state: State, nested: boolean) {
  out.push(cmd);
  const inner = unwrapLauncher(cmd);
  if (inner) {
    cmd.launches = true;
    if (inner === 'unresolved') {
      cmd.unresolved = true;
      return;
    }
    for (const c of inner) {
      if (!c.name) state.opaque = true;
      addCommand(c, out, state, nested);
    }
    return;
  }
  const name = cmd.name ? path.basename(cmd.name) : undefined;
  if (name && SHELLS.has(name)) shellCode(cmd, out, state);
  if (name === 'source' || name === '.') cmd.runs = 'file';
  if (name === 'eval') {
    if (cmd.args.some((a) => a === undefined)) state.opaque = true;
    else parseInto(cmd.args.join(' '), out, state, true);
  }
}

/** Options of bash-like shells that take a value. */
const SHELL_VALUE_OPTS = new Set(['-o', '+o', '-O', '+O', '--rcfile', '--init-file']);

/** Finds the code a shell runs: a `-c` string (parsed too), a script file, or stdin. */
function shellCode(cmd: SimpleCommand, out: SimpleCommand[], state: State) {
  const args = cmd.args;
  let sawC = false;
  let stdinFlag = false;
  let i = 0;
  while (i < args.length) {
    const a = args[i];
    if (a === undefined) break;
    if (a === '--' || a === '-') {
      i++;
      break;
    }
    if (SHELL_VALUE_OPTS.has(a)) {
      i += 2;
      continue;
    }
    if (a.startsWith('--')) {
      i++;
      continue;
    }
    if (/^[-+][A-Za-z]+$/.test(a)) {
      if (a[0] === '-' && a.includes('c')) sawC = true;
      if (a[0] === '-' && /[si]/.test(a)) stdinFlag = true;
      i++;
      continue;
    }
    break;
  }
  if (sawC) {
    const code = args[i];
    if (i >= args.length || code === undefined) state.opaque = true;
    else parseInto(code, out, state, true);
  } else if (i < args.length && !stdinFlag) cmd.runs = 'file';
  else cmd.runs = 'stdin';
}

function envUnsets(args: (string | undefined)[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === undefined) continue;
    if ((a === '-u' || a === '--unset') && args[i + 1]) out.push(args[++i]!);
    else if (/^-u./.test(a)) out.push(a.slice(2));
    else if (a.startsWith('--unset=')) out.push(a.slice('--unset='.length));
    else if (!a.startsWith('-')) break;
  }
  return out;
}

function collectRedirect(node: Node, cmd: SimpleCommand, state: State) {
  const op = node.children.find((c) => c && !c.isNamed)?.text ?? '';
  const dest = node.childForFieldName('destination');
  // `2>&1`, `>&-`: duplicating or closing a descriptor writes no file.
  if (op.includes('&') && dest && /^[0-9-]+$/.test(dest.text)) return;
  const word = wordFrom(dest, state);
  if (op.includes('>')) cmd.writes.push(word);
  if (op.includes('<') && !op.includes('<<')) cmd.reads.push(word);
}

function parseInto(code: string, out: SimpleCommand[], state: State, nested: boolean) {
  if (!parser) throw new Error('Call initBash() first');
  if (state.depth > MAX_DEPTH) {
    state.opaque = true;
    return;
  }
  const tree = parser.parse(code);
  if (!tree) {
    state.opaque = true;
    return;
  }
  try {
    walk(tree.rootNode, out, state, nested);
  } finally {
    tree.delete();
  }
}

/** True when the script may change HOME, so `$HOME` can't be read as `~`. */
const changesHome = (script: string) => /\bHOME\b/.test(script.replace(/\$\{HOME\}|\$HOME\b/g, ''));

/**
 * Every simple command in a bash script, including inside pipes, subshells, $(…), heredocs,
 * bash -c, eval and launchers like env, xargs and find -exec.
 */
export function parseBash(code: string): ParsedScript {
  const state: State = { opaque: false, homeStable: !changesHome(code), depth: 0 };
  const commands: SimpleCommand[] = [];
  try {
    parseInto(code, commands, state, false);
  } catch {
    // A parser failure is never an allow.
    state.opaque = true;
  }
  return { commands, opaque: state.opaque };
}
