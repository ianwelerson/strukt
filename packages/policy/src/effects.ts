/**
 * What a command writes, for the programs Strukt models. Both lines of the guard use it: the
 * refusal rules deny writes they know are bad, and the allowlist lets a writer run only when
 * every destination is known and allowed. A program not modelled here has unknown effects.
 */
import path from 'node:path';
import type { SimpleCommand } from './bash';
import { literalWord, runtimeWord, type Word } from './words';

export type TargetKind =
  /** A file or folder created or overwritten. */
  | 'file'
  /** Removed or moved away, with everything inside. */
  | 'remove'
  /** A folder that receives a whole tree (recursive copy, extraction). */
  | 'tree';

export interface Target {
  word: Word;
  kind: TargetKind;
}

export interface Effects {
  writes: Target[];
  /** Links created and where they point (`ln -s to from`), resolved by the caller. */
  links: { to: Word; at: Word; symbolic: boolean }[];
  /** Set when the program's effects can't be modelled from its argv, with why. */
  unknown?: string;
}

/** Splits argv into options (with values) and operands. */
export function operands(words: Word[], valueOptions: readonly string[] = []): { ops: Word[]; opts: Word[] } {
  const ops: Word[] = [];
  const opts: Word[] = [];
  let end = false;
  for (let i = 0; i < words.length; i++) {
    const w = words[i]!;
    const v = w.value;
    if (end || v === undefined || !v.startsWith('-') || v === '-') {
      ops.push(w);
      continue;
    }
    if (v === '--') {
      end = true;
      continue;
    }
    opts.push(w);
    if (valueOptions.includes(v) && words[i + 1]) opts.push(words[++i]!);
  }
  return { ops, opts };
}

/** The value of `-x VALUE`, `-xVALUE`, `--long VALUE` or `--long=VALUE`. */
export function optionValues(words: Word[], short: string[], long: string[]): Word[] {
  const out: Word[] = [];
  for (let i = 0; i < words.length; i++) {
    const v = words[i]!.value;
    if (v === undefined) continue;
    if (v === '--') break;
    if ([...short, ...long].includes(v)) {
      const next = words[i + 1];
      if (next) out.push(next);
      i++;
    } else if (long.some((l) => v.startsWith(`${l}=`))) out.push(literalWord(v.slice(v.indexOf('=') + 1)));
    else if (short.some((s) => v.startsWith(s) && !v.startsWith('--') && v.length > s.length))
      out.push(literalWord(v.slice(2)));
  }
  return out;
}

const has = (words: Word[], ...flags: string[]) =>
  words.some((w) => w.value !== undefined && flags.includes(w.value));

/** Short flag `c` present, also bundled (`-rf`). */
const hasShort = (words: Word[], c: string) =>
  words.some((w) => w.value !== undefined && /^-[A-Za-z]+$/.test(w.value) && w.value.includes(c));

const file = (word: Word): Target => ({ word, kind: 'file' });
const remove = (word: Word): Target => ({ word, kind: 'remove' });

/** `cp a b dest`, `mv`, `ln`, `install`: the destination and what lands in it. */
function intoDest(words: Word[], valueOpts: string[], recursive: boolean): Effects {
  const targetDir = optionValues(words, ['-t'], ['--target-directory']);
  const { ops } = operands(words, [...valueOpts, '-t', '--target-directory']);
  const kind: TargetKind = recursive ? 'tree' : 'file';
  const writes: Target[] = [];
  const dest = targetDir[0] ?? ops[ops.length - 1];
  const sources = targetDir.length ? ops : ops.slice(0, -1);
  if (!dest) return { writes, links: [] };
  writes.push({ word: dest, kind });
  // When the destination is a folder, each source lands inside it under its own name.
  if (dest.value !== undefined)
    for (const s of sources) {
      if (s.value === undefined) writes.push({ word: runtimeWord(`${dest.raw}/…`), kind });
      else writes.push({ word: literalWord(path.join(dest.value, path.basename(s.value))), kind });
    }
  else if (dest.forms) for (const _ of sources) writes.push({ word: dest, kind });
  return { writes, links: [] };
}

type Extractor = (words: Word[], cmd: SimpleCommand) => Effects;

const none = (): Effects => ({ writes: [], links: [] });
const unknown = (why: string): Effects => ({ writes: [], links: [], unknown: why });

/** sed: in-place edits and the `w` command write files; `e` runs commands. */
function sed(words: Word[]): Effects {
  const scripts = optionValues(words, ['-e', '-f'], ['--expression', '--file']);
  // BSD sed takes `-i ''` (an empty backup suffix) as a separate word.
  const ops = operands(words, ['-e', '-f', '--expression', '--file', '-l']).ops.filter((w) => w.value !== '');
  const inPlace = words.some(
    (w) => w.value !== undefined && (/^-[a-zA-Z]*[iI]/.test(w.value) || w.value.startsWith('--in-place')),
  );
  const scriptWords = scripts.length ? scripts : ops.slice(0, 1);
  const filesStart = scripts.length ? 0 : 1;
  const out: Effects = { writes: [], links: [] };
  if (has(words, '-f', '--file') || words.some((w) => w.value?.startsWith('--file=')))
    return unknown('runs a sed script from a file');
  for (const s of scriptWords) {
    if (s.value === undefined) return unknown('its sed script is built at runtime');
    if (!simpleSedScript(s.value)) return unknown('its sed script may write files or run commands');
  }
  if (inPlace) out.writes.push(...ops.slice(filesStart).map(file));
  return out;
}

/** Substitutions, prints and deletes only: no `w`, `W`, `e`, `r`-less, no `s///w` or `s///e`. */
function simpleSedScript(script: string): boolean {
  const parts = script.split(/[;\n]/).map((p) => p.trim());
  return parts.every(
    (p) =>
      p === '' ||
      /^(\d+|\$|\/[^/]*\/)?(,(\d+|\$|\/[^/]*\/))?\s*[pdqnN=]?$/.test(p) ||
      /^(\d+|\$|\/[^/]*\/)?(,(\d+|\$|\/[^/]*\/))?\s*s(.)(?:(?!\4).)*\4(?:(?!\4).)*\4[gIip0-9]*$/.test(p) ||
      /^(\d+|\$|\/[^/]*\/)?(,(\d+|\$|\/[^/]*\/))?\s*y(.)(?:(?!\4).)*\4(?:(?!\4).)*\4$/.test(p),
  );
}

function tar(words: Word[]): Effects {
  const first = words[0]?.value ?? '';
  const bundle = first.startsWith('--') ? '' : first.replace(/^-/, '');
  const creating = /[cru]/.test(bundle) || has(words, '--create', '--append', '--update');
  const out: Effects = { writes: [], links: [] };
  for (const d of optionValues(words, ['-C'], ['--directory'])) out.writes.push({ word: d, kind: 'tree' });
  const archives = optionValues(words, ['-f'], ['--file']);
  // `tar -xf a.tar` / `tar xf a.tar`: the archive follows the bundle that holds `f`.
  if (!archives.length && /f/.test(bundle) && words[1]) archives.push(words[1]);
  if (creating) out.writes.push(...archives.map(file));
  else if (!optionValues(words, ['-C'], ['--directory']).length)
    out.writes.push({ word: literalWord('.'), kind: 'tree' });
  return out;
}

const EXTRACTORS: Record<string, Extractor> = {
  rm: (w) => ({ writes: operands(w).ops.map(remove), links: [] }),
  rmdir: (w) => ({ writes: operands(w).ops.map(remove), links: [] }),
  unlink: (w) => ({ writes: operands(w).ops.map(remove), links: [] }),
  touch: (w) => ({ writes: operands(w, ['-r', '-t', '-d', '-A']).ops.map(file), links: [] }),
  mkdir: (w) => ({ writes: operands(w, ['-m']).ops.map(file), links: [] }),
  tee: (w) => ({ writes: operands(w).ops.map(file), links: [] }),
  truncate: (w) => ({ writes: operands(w, ['-s', '-r']).ops.map(file), links: [] }),
  chmod: (w) => {
    const { ops } = operands(w);
    const files = w.some((x) => x.value?.startsWith('--reference')) ? ops : ops.slice(1);
    return { writes: files.map(file), links: [] };
  },
  chown: (w) => ({ writes: operands(w).ops.slice(1).map(file), links: [] }),
  chgrp: (w) => ({ writes: operands(w).ops.slice(1).map(file), links: [] }),
  chflags: (w) => ({ writes: operands(w).ops.slice(1).map(file), links: [] }),
  xattr: (w) => ({ writes: operands(w).ops.map(file), links: [] }),
  mktemp: (w) => {
    const dirs = optionValues(w, ['-p'], ['--tmpdir']);
    const { ops } = operands(w, ['-p', '--tmpdir', '-t']);
    if (dirs.length) return { writes: dirs.map((d) => ({ word: d, kind: 'tree' as const })), links: [] };
    // A template with a folder in it creates the file there; a bare one goes to the temp folder.
    return { writes: ops.filter((o) => o.value === undefined || o.value.includes('/')).map(file), links: [] };
  },
  cp: (w) => intoDest(w, ['-S'], hasShort(w, 'r') || hasShort(w, 'R') || hasShort(w, 'a')),
  mv: (w) => {
    const e = intoDest(w, [], false);
    const { ops } = operands(w, ['-t', '--target-directory']);
    const t = optionValues(w, ['-t'], ['--target-directory']).length;
    e.writes.push(...(t ? ops : ops.slice(0, -1)).map(remove));
    return e;
  },
  install: (w) =>
    hasShort(w, 'd')
      ? { writes: operands(w, ['-m', '-o', '-g']).ops.map(file), links: [] }
      : intoDest(w, ['-m', '-o', '-g', '-B', '-f', '-M', '-T'], false),
  ln: (w) => {
    const e = intoDest(w, [], false);
    const { ops } = operands(w, ['-t', '--target-directory']);
    const t = optionValues(w, ['-t'], ['--target-directory']).length;
    const symbolic = hasShort(w, 's') || has(w, '--symbolic');
    const dest = t ? optionValues(w, ['-t'], ['--target-directory'])[0]! : ops[ops.length - 1];
    if (dest) for (const to of t ? ops : ops.slice(0, -1)) e.links.push({ to, at: dest, symbolic });
    // `ln -s target` with one operand links into the current folder.
    if (ops.length === 1 && !t) e.links.push({ to: ops[0]!, at: literalWord('.'), symbolic });
    return e;
  },
  dd: (w) => ({
    writes: w.filter((x) => x.value?.startsWith('of=')).map((x) => file(literalWord(x.value!.slice(3)))),
    links: [],
    ...(w.some((x) => x.value === undefined) ? { unknown: 'an operand is built at runtime' } : {}),
  }),
  sed: (w) => sed(w),
  sort: (w) => {
    if (w.some((x) => x.value?.startsWith('--compress-program'))) return unknown('runs a program');
    return { writes: optionValues(w, ['-o'], ['--output']).map(file), links: [] };
  },
  uniq: (w) => ({ writes: operands(w, ['-f', '-s']).ops.slice(1, 2).map(file), links: [] }),
  xxd: (w) => ({ writes: hasShort(w, 'r') ? operands(w).ops.slice(1, 2).map(file) : [], links: [] }),
  tar: (w) => tar(w),
  rsync: (w) => {
    const { ops } = operands(w, ['-e', '--rsh', '--rsync-path', '-f', '--filter']);
    if (has(w, '-e', '--rsh') || w.some((x) => x.value?.startsWith('--rsh')))
      return unknown('runs a program');
    const dest = ops[ops.length - 1];
    return { writes: dest ? [{ word: dest, kind: 'tree' }] : [], links: [] };
  },
  curl: (w) => {
    const writes = optionValues(
      w,
      ['-o', '-D', '-c'],
      [
        '--output',
        '--dump-header',
        '--cookie-jar',
        '--trace',
        '--trace-ascii',
        '--stderr',
        '--output-dir',
        '--etag-save',
      ],
    ).map(file);
    if (hasShort(w, 'O') || has(w, '--remote-name', '--remote-name-all') || hasShort(w, 'J'))
      writes.push({ word: literalWord('.'), kind: 'tree' });
    return { writes, links: [] };
  },
  wget: (w) => {
    const writes = optionValues(
      w,
      ['-O', '-o', '-a'],
      ['--output-document', '--output-file', '--append-output'],
    ).map(file);
    const prefix = optionValues(w, ['-P'], ['--directory-prefix']);
    writes.push(
      ...(prefix.length ? prefix : [literalWord('.')]).map((word) => ({ word, kind: 'tree' as const })),
    );
    return { writes, links: [] };
  },
  find: (w) => {
    const roots: Word[] = [];
    for (const x of w) {
      if (x.value !== undefined && /^[-(!]/.test(x.value)) break;
      roots.push(x);
    }
    const writes: Target[] = [];
    if (has(w, '-delete')) writes.push(...(roots.length ? roots : [literalWord('.')]).map(remove));
    for (let i = 0; i < w.length; i++)
      if (/^-(fprint|fprint0|fprintf|fls)$/.test(w[i]!.value ?? '') && w[i + 1]) writes.push(file(w[i + 1]!));
    return { writes, links: [] };
  },
  unzip: (w) => {
    const d = optionValues(w, ['-d'], []);
    return {
      writes: (d.length ? d : [literalWord('.')]).map((word) => ({ word, kind: 'tree' as const })),
      links: [],
    };
  },
  zip: (w) => ({ writes: operands(w).ops.slice(0, 1).map(file), links: [] }),
  eslint: (w) => ({
    writes: optionValues(w, ['-o'], ['--output-file', '--cache-location']).map(file),
    links: [],
  }),
  prettier: (w) => ({
    writes: has(w, '--write', '-w')
      ? operands(w, ['--config', '--plugin', '--ignore-path']).ops.map(file)
      : [],
    links: [],
  }),
};

/** The effects of one command, or `unknown` when it isn't a modelled writer. */
export function effectsOf(cmd: SimpleCommand, name: string | undefined): Effects {
  const extractor = name ? EXTRACTORS[name] : undefined;
  if (!extractor) return none();
  return extractor(cmd.words, cmd);
}

/** True when the program is one the effects model knows. */
export const isModelledWriter = (name: string) => name in EXTRACTORS;
