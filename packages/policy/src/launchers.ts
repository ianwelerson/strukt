/**
 * Launchers: programs that run another program (`env git push`, `xargs rm`, `find -exec`).
 * Every check must see the real program, so the parser unwraps them into the inner command.
 * When the inner argv can't be fully known (xargs and find add arguments at runtime), those
 * arguments are marked as runtime words; when the launcher's own options aren't understood,
 * the launcher is marked unresolved and the guard asks.
 */
import path from 'node:path';
import { makeCommand, type SimpleCommand } from './bash';
import { literalWord, runtimeWord, type Word } from './words';

type Unwrapped = SimpleCommand[] | 'unresolved' | null;

/** Options that take a value, per launcher. Short ones may also be glued (`-n5`). */
interface Spec {
  /** Options followed by a value. */
  values: string[];
  /** Options that stand alone. Anything else starting with `-` makes the launcher unresolved. */
  flags: string[];
  /** Long options written `--name=value`. */
  longValues?: string[];
  /** Positional words before the command (timeout's duration). */
  positional?: number;
  /** Takes `-10` style options (nice). */
  numeric?: boolean;
}

const SPECS: Record<string, Spec> = {
  command: { values: [], flags: ['-p'] },
  builtin: { values: [], flags: [] },
  exec: { values: ['-a'], flags: ['-c', '-l', '-cl', '-lc'] },
  nohup: { values: [], flags: [] },
  time: { values: [], flags: ['-p'] },
  nice: { values: ['-n'], flags: [], longValues: ['--adjustment'], numeric: true },
  timeout: {
    values: ['-s', '-k'],
    flags: ['--preserve-status', '--foreground', '-v', '--verbose'],
    longValues: ['--signal', '--kill-after'],
    positional: 1,
  },
  stdbuf: { values: ['-i', '-o', '-e'], flags: [], longValues: ['--input', '--output', '--error'] },
  caffeinate: { values: ['-t', '-w'], flags: ['-d', '-i', '-m', '-s', '-u'] },
  sudo: {
    values: ['-u', '-g', '-C', '-h', '-p', '-D', '-r', '-t', '-U', '-T'],
    flags: ['-A', '-b', '-E', '-H', '-k', '-n', '-P', '-S', '-i', '-s', '-K', '-B', '-N'],
    longValues: ['--user', '--group', '--prompt', '--chdir'],
  },
  doas: { values: ['-u', '-C'], flags: ['-n', '-s'] },
};
SPECS.gtimeout = SPECS.timeout!;

/** Splits off the inner command after a launcher's options. */
function afterOptions(words: Word[], spec: Spec): number | 'unresolved' {
  let i = 0;
  while (i < words.length) {
    const a = words[i]!.value;
    if (a === undefined) return 'unresolved';
    if (a === '--') return i + 1;
    if (!a.startsWith('-') || a === '-') break;
    if (spec.flags.includes(a)) i++;
    else if (spec.values.includes(a)) i += 2;
    else if (spec.values.some((v) => a.startsWith(v) && v.length === 2 && a.length > 2)) i++;
    else if (spec.longValues?.some((v) => a.startsWith(`${v}=`))) i++;
    else if (spec.numeric && /^-\d+$/.test(a)) i++;
    else return 'unresolved';
  }
  return i + (spec.positional ?? 0);
}

function inner(cmd: SimpleCommand, via: string, words: Word[], extra: Partial<SimpleCommand> = {}) {
  const [nameWord, ...rest] = words;
  if (!nameWord) return null;
  return makeCommand(nameWord, rest, {
    nested: cmd.nested,
    text: cmd.text,
    via,
    ...extra,
  });
}

/** `env [-i] [-u NAME] [NAME=value…] [cmd…]` */
function unwrapEnv(cmd: SimpleCommand): Unwrapped {
  const words = cmd.words;
  const assigns: string[] = [];
  let i = 0;
  while (i < words.length) {
    const a = words[i]!.value;
    if (a === undefined) return 'unresolved';
    if (a === '--') {
      i++;
      break;
    }
    if (a === '-i' || a === '--ignore-environment' || a === '-' || a === '-0' || a === '-v') i++;
    else if (a === '-u' || a === '--unset') i += 2;
    else if (/^-u./.test(a) || a.startsWith('--unset=')) i++;
    // -S splits a string into argv, -C/-P change folder and PATH: too much to model.
    else if (a.startsWith('-')) return 'unresolved';
    else break;
  }
  while (i < words.length) {
    const a = words[i]!.value;
    if (a === undefined) return 'unresolved';
    if (!/^[A-Za-z_]\w*=/.test(a)) break;
    assigns.push(a);
    i++;
  }
  cmd.assigns.push(...assigns);
  const c = inner(cmd, 'env', words.slice(i), { assigns: [...assigns], unsets: [...cmd.unsets] });
  return c ? [c] : null;
}

/** xargs: the inner command gets arguments read from stdin. */
const XARGS_VALUES = ['-I', '-L', '-n', '-P', '-s', '-d', '-E', '-a', '-R', '-S', '-J'];
const XARGS_FLAGS = ['-0', '-r', '-t', '-p', '-x', '-o', '--null', '--no-run-if-empty', '--verbose'];

function unwrapXargs(cmd: SimpleCommand): Unwrapped {
  const words = cmd.words;
  let replace: string | undefined;
  let i = 0;
  while (i < words.length) {
    const a = words[i]!.value;
    if (a === undefined) return 'unresolved';
    if (a === '--') {
      i++;
      break;
    }
    if (!a.startsWith('-')) break;
    if (XARGS_FLAGS.includes(a)) i++;
    else if (XARGS_VALUES.includes(a)) {
      if (a === '-I' || a === '-J') replace = words[i + 1]?.value;
      i += 2;
    } else if (XARGS_VALUES.some((v) => a.startsWith(v))) {
      if (a.startsWith('-I') || a.startsWith('-J')) replace = a.slice(2);
      i++;
    } else if (a.startsWith('-i')) {
      replace = a.slice(2) || '{}';
      i++;
    } else if (/^--[a-z-]+=/.test(a)) i++;
    else return 'unresolved';
  }
  let rest = words.slice(i);
  if (!rest.length) rest = [literalWord('echo')];
  if (replace) {
    const r = replace;
    rest = rest.map((w, j) =>
      j > 0 && (w.value === undefined || w.value.includes(r)) ? runtimeWord(w.raw) : w,
    );
    if (rest[0]?.value?.includes(r)) return 'unresolved';
  } else rest = [...rest, runtimeWord('<stdin>')];
  const c = inner(cmd, 'xargs', rest);
  return c ? [c] : null;
}

/** find … -exec cmd {} ; / + (also -execdir, -ok, -okdir). */
function unwrapFind(cmd: SimpleCommand): Unwrapped {
  const out: SimpleCommand[] = [];
  const words = cmd.words;
  for (let i = 0; i < words.length; i++) {
    const a = words[i]!.value;
    if (a === undefined) continue;
    if (!/^-(exec|execdir|ok|okdir)$/.test(a)) continue;
    const argv: Word[] = [];
    let j = i + 1;
    for (; j < words.length; j++) {
      const w = words[j]!;
      if (w.value === ';' || w.value === '+') break;
      argv.push(w.value !== undefined && w.value.includes('{}') ? runtimeWord(w.raw) : w);
    }
    if (j >= words.length) return 'unresolved';
    if (!argv[0]?.value) return 'unresolved';
    const c = inner(cmd, 'find', argv);
    if (c) out.push(c);
    i = j;
  }
  return out.length ? out : null;
}

/** The commands a launcher runs; null when `cmd` isn't a launcher (or runs nothing). */
export function unwrapLauncher(cmd: SimpleCommand): Unwrapped {
  if (!cmd.name) return null;
  const name = path.basename(cmd.name);
  if (name === 'env') return unwrapEnv(cmd);
  if (name === 'xargs') return unwrapXargs(cmd);
  if (name === 'find') return unwrapFind(cmd);
  const spec = SPECS[name];
  if (!spec) return null;
  // `command -v git` only looks the name up.
  if (name === 'command' && cmd.words.some((w) => w.value === '-v' || w.value === '-V')) return null;
  const at = afterOptions(cmd.words, spec);
  if (at === 'unresolved') return 'unresolved';
  const c = inner(cmd, name, cmd.words.slice(at));
  return c ? [c] : null;
}

/** Programs treated as launchers. */
export const LAUNCHERS = new Set([...Object.keys(SPECS), 'env', 'xargs']);
