/**
 * Where a path really points. Paths are resolved against every folder the script may be in
 * (it can `cd`), `~` is the user's home, and the deepest folder that exists is passed through
 * realpath so a symlink in the space can't stand in for a folder outside it.
 */
import { realpathSync } from 'node:fs';
import path from 'node:path';
import type { SimpleCommand } from './bash';
import { climbsAfterGlob, globMayTouch, staticPrefix, unescapePattern, type Word } from './words';

export interface PathContext {
  spaceRoot: string;
  home: string;
  /** Resolves symlinks in the existing part of a path. Tests pass their own. */
  realpath?: (p: string) => string;
}

/** realpath of the deepest existing ancestor, with the rest appended. */
export function realResolve(p: string): string {
  let head = p;
  const tail: string[] = [];
  for (;;) {
    try {
      const real = realpathSync.native(head);
      return tail.length ? path.join(real, ...tail.reverse()) : real;
    } catch {
      const parent = path.dirname(head);
      if (parent === head) return p;
      tail.push(path.basename(head));
      head = parent;
    }
  }
}

const expandHome = (p: string, home: string) =>
  p === '~' ? home : p.startsWith('~/') ? path.join(home, p.slice(2)) : p;

/** Lexical absolute path of a literal, from one folder. */
export const absolute = (p: string, cwd: string, home: string) => path.resolve(cwd, expandHome(p, home));

/** Both the lexical path and where it really points, so a check can use either. */
export function spellings(abs: string, ctx: PathContext): string[] {
  const real = (ctx.realpath ?? realResolve)(abs);
  return real === abs ? [abs] : [abs, real];
}

const lower = (p: string) => p.toLowerCase();

/** `target` is `root` or inside it. Case-insensitive, like the default macOS volume. */
export function inside(target: string, root: string): boolean {
  const rel = path.relative(lower(root), lower(target));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/** The folders a command may run in. */
export interface Cwds {
  dirs: string[];
  /** Some `cd` went somewhere that can't be known before running. */
  unknown: boolean;
}

const MAX_CWDS = 16;

/**
 * Every folder the script's commands may run in. Order-independent on purpose: subshells,
 * `||` and loops make the real order hard to know, so each `cd` adds to the set.
 */
export function cwdsOf(commands: SimpleCommand[], ctx: PathContext): Cwds {
  const dirs = new Set([ctx.spaceRoot]);
  let unknown = false;
  const cds = commands.filter((c) => c.name === 'cd' || c.name === 'pushd' || c.name === 'popd');
  for (let round = 0; round < 3; round++) {
    for (const cd of cds) {
      if (cd.name === 'popd') continue;
      const operands = cd.words.filter((w) => !(w.value?.startsWith('-') && w.value !== '-'));
      const target = operands[0];
      if (!target) {
        dirs.add(ctx.home);
        continue;
      }
      if (target.value === undefined || target.value === '-' || target.value.startsWith('+')) {
        unknown = true;
        continue;
      }
      for (const d of [...dirs]) dirs.add(absolute(target.value, d, ctx.home));
      if (dirs.size > MAX_CWDS) return { dirs: [...dirs], unknown: true };
    }
  }
  return { dirs: [...dirs], unknown };
}

/** One way a word may name a path. */
export interface PathForm {
  /** Absolute path (lexical). For a glob, its literal leading folder. */
  path: string;
  /** The glob pattern (absolute) when the word has one. */
  glob?: string;
  /** A glob that may climb out with `..` after its first wildcard. */
  climbs?: boolean;
}

/**
 * The paths a word may name, from every folder the command may run in. Undefined when it
 * can't be known (built at runtime, or relative after a `cd` to an unknown place).
 */
export function pathForms(
  word: Word,
  cwds: Cwds,
  ctx: PathContext,
  cwdOverride?: string,
): PathForm[] | undefined {
  if (!word.forms) return undefined;
  const out: PathForm[] = [];
  for (const form of word.forms) {
    const literal = unescapePattern(form);
    const relative = !literal.startsWith('/') && !literal.startsWith('~');
    if (relative && cwds.unknown && !cwdOverride) return undefined;
    const bases = cwdOverride ? [cwdOverride] : relative ? cwds.dirs : [ctx.spaceRoot];
    for (const base of bases) {
      if (!word.glob) {
        out.push({ path: absolute(literal, base, ctx.home) });
        continue;
      }
      const prefix = staticPrefix(form);
      const absPrefix = absolute(prefix || '.', base, ctx.home);
      // The glob as an absolute pattern: the resolved prefix plus the wildcard segments.
      const segs = form.split('/');
      const firstGlob = segs.findIndex((s) => /(^|[^\\])[*?[]/.test(s));
      const tail = segs.slice(firstGlob).join('/');
      out.push({ path: absPrefix, glob: `${absPrefix}/${tail}`, climbs: climbsAfterGlob(form) });
    }
  }
  return out;
}

/** Could this form name `target`, something in it, or (with `ancestors`) a folder holding it? */
export function formTouches(form: PathForm, target: string, ctx: PathContext, ancestors: boolean): boolean {
  for (const p of spellings(form.path, ctx)) {
    if (form.glob) {
      if (form.climbs) return true;
      const pattern = p + form.glob.slice(form.path.length);
      if (inside(p, target) || globMayTouch(pattern, target, ancestors)) return true;
      if (ancestors && inside(target, p)) return true;
    } else {
      if (inside(p, target)) return true;
      if (ancestors && inside(target, p)) return true;
    }
  }
  return false;
}
