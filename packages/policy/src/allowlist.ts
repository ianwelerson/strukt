/**
 * The allowlist: the guard's first line (ADR 0003). A command runs without asking only when
 * its program is listed here and its arguments pass the program's rule. Everything else is an
 * approval card. Rules are written to fail closed: an option they don't know, a word built at
 * runtime or a path they can't place makes them ask.
 */
import { existsSync } from 'node:fs';
import path from 'node:path';
import { makeCommand, type SimpleCommand } from './bash';
import { effectsOf, operands } from './effects';
import { inside, pathForms, spellings, type Cwds } from './paths';
import { gitSubcommand, pathContext, READ_ONLY_MODES, secretPaths, type PolicyContext } from './rules';
import type { Word } from './words';

/**
 * What kind of action a command is, so modes can treat it: `read` only looks at things,
 * `write` changes files, `run` runs code (scripts, tools), `other` is anything else.
 */
export type ActionKind = 'read' | 'write' | 'run' | 'other';

export type Allowed = { ok: true } | { ok: false; reason: string; kind: ActionKind };

const OK: Allowed = { ok: true };
const ask = (reason: string, kind: ActionKind = 'other'): Allowed => ({ ok: false, reason, kind });

/** Where real programs live. A command named by any other path is a file in the space. */
const SYSTEM_BINS = ['/bin', '/usr/bin', '/usr/sbin', '/sbin', '/usr/local/bin', '/opt/homebrew/bin'];

export function programName(cmd: SimpleCommand): string | undefined {
  const name = cmd.name;
  if (!name) return undefined;
  if (!name.includes('/')) return name;
  return SYSTEM_BINS.includes(path.dirname(name)) ? path.basename(name) : undefined;
}

/** Variables that change which programs run or how they behave. */
export const RISKY_VARS =
  /^(PATH|HOME|IFS|ENV|BASH_ENV|SHELLOPTS|BASHOPTS|PS4|PROMPT_COMMAND|CDPATH|GLOBIGNORE|TMPDIR|LD_\w+|DYLD_\w+|NODE_OPTIONS|NODE_PATH|PYTHON\w*|PERL5\w*|PERLLIB|RUBY\w*|GEM_\w+|GIT_\w+|PAGER|MANPAGER|EDITOR|VISUAL|LESSOPEN|LESSCLOSE|npm_config_\w+|NPM_CONFIG_\w+|PNPM_\w+|YARN_\w+|SSH_\w+|SUDO_ASKPASS|ZDOTDIR|XDG_CONFIG_HOME)$/;

/** Programs that only read, with any arguments (option rules below for the few exceptions). */
// prettier-ignore
const READERS = new Set([
  'cat', 'head', 'tail', 'wc', 'ls', 'tree', 'file', 'stat', 'du', 'df', 'echo', 'printf', 'pwd',
  'which', 'whereis', 'type', 'basename', 'dirname', 'realpath', 'readlink', 'date', 'uname',
  'whoami', 'id', 'groups', 'true', 'false', 'test', '[', ':', 'sort', 'uniq', 'cut', 'tr', 'diff',
  'cmp', 'comm', 'nl', 'fold', 'column', 'paste', 'join', 'expand', 'unexpand', 'rev', 'tac', 'seq',
  'sleep', 'md5', 'md5sum', 'shasum', 'sha1sum', 'sha256sum', 'sha512sum', 'cksum', 'od', 'xxd',
  'hexdump', 'strings', 'jq', 'grep', 'egrep', 'fgrep', 'rg', 'ag', 'fd', 'find', 'less', 'more',
  'printenv', 'locale', 'ps', 'pgrep', 'uptime', 'sw_vers', 'nproc', 'getconf', 'vm_stat', 'lsof',
  'cd', 'pushd', 'popd', 'set', 'shopt', 'export', 'declare', 'local', 'typeset', 'readonly', 'unset',
  'read', 'mapfile', 'readarray', 'shift', 'exit', 'return', 'break', 'continue', 'wait', 'hash',
  'ulimit', 'umask', 'getopts', 'let', 'eval', 'sed', 'base64', 'gzip', 'gunzip', 'zcat', 'bat', 'yq',
  'sysctl', 'defaults', 'mdfind', 'mdls', 'plutil', 'tput', 'tty', 'command', 'builtin', 'time',
  'nohup', 'timeout', 'gtimeout', 'nice', 'xargs', 'env', 'stdbuf', 'caffeinate', 'exec', 'sum',
  'expr', 'bc', 'look', 'fmt', 'pr', 'iconv',
]);

/** Builtins and tools whose arguments are never paths, so runtime values are fine. */
// prettier-ignore
const NO_PATHS = new Set([
  'echo', 'printf', 'test', '[', 'true', 'false', ':', 'expr', 'sleep', 'seq', 'set', 'export',
  'declare', 'local', 'typeset', 'readonly', 'unset', 'read', 'shift', 'exit', 'return', 'break',
  'continue', 'let', 'getopts', 'wait', 'bc',
]);

/** The folders a recursive reader walks: its path operands, without the search pattern. */
function searchRoots(cmd: SimpleCommand, name: string): Word[] {
  if (name === 'find') {
    const roots: Word[] = [];
    for (const w of cmd.words) {
      if (w.value !== undefined && /^[-(!]/.test(w.value)) break;
      roots.push(w);
    }
    return roots;
  }
  const { ops } = operands(cmd.words, [
    '-e',
    '-f',
    '--regexp',
    '--file',
    '-g',
    '--glob',
    '-t',
    '--type',
    '-m',
    '-A',
    '-B',
    '-C',
    '-d',
    '-L',
  ]);
  const patternGiven = cmd.words.some((w) => /^(-e|-f|--regexp|--file)(=|$)/.test(w.value ?? ''));
  const takesPattern = ['grep', 'egrep', 'fgrep', 'rg', 'ag', 'fd'].includes(name);
  return takesPattern && !patternGiven ? ops.slice(1) : ops;
}

/** Readers that walk folders and read every file in them. */
const RECURSIVE_READERS = new Set(['grep', 'egrep', 'fgrep', 'rg', 'ag', 'du', 'tree', 'find', 'fd', 'ls']);

/** Programs that only write where their operands say (modelled in effects.ts). */
// prettier-ignore
const WRITERS = new Set([
  'rm', 'rmdir', 'unlink', 'touch', 'mkdir', 'tee', 'truncate', 'chmod', 'cp', 'mv', 'ln', 'mktemp',
]);

/** Local dev tools a project runs (also via `pnpm exec`, `npx --no-install`). */
// prettier-ignore
const DEV_TOOLS = new Set([
  'tsc', 'vitest', 'jest', 'mocha', 'eslint', 'prettier', 'biome', 'oxlint', 'turbo', 'playwright',
  'stylelint',
]);

/** Programs whose `--version` and `--help` are fine to run. */
// prettier-ignore
const VERSIONED = new Set([
  'node', 'npm', 'pnpm', 'yarn', 'bun', 'deno', 'python', 'python3', 'ruby', 'go', 'cargo', 'rustc',
  'java', 'git', 'gh', 'glab', 'docker', 'brew', 'make', 'cmake', 'clang', 'gcc', 'swift',
  'xcodebuild', ...DEV_TOOLS,
]);

const anyRuntime = (words: Word[]) => words.some((w) => w.forms === undefined);
const values = (words: Word[]) => words.map((w) => w.value);

interface Env {
  cwds: Cwds;
  ctx: PolicyContext;
  /** Runs both lines of the guard on a command the allowlist builds itself (`pnpm exec tsc`). */
  recheck: (cmd: SimpleCommand) => Allowed;
}

/** Every write target of a command is known and in a writable place for this mode. */
function writesAllowed(cmd: SimpleCommand, name: string | undefined, env: Env): Allowed {
  const { ctx, cwds } = env;
  const pctx = pathContext(ctx);
  const effects = effectsOf(cmd, name);
  if (effects.unknown) return ask(`${name} ${effects.unknown}`, 'write');
  const targets = [...cmd.writes, ...effects.writes.map((t) => t.word)];
  const readOnly = READ_ONLY_MODES.includes(ctx.mode);
  const roots = readOnly
    ? ctx.mode === 'planning' && ctx.notesDir
      ? [ctx.notesDir]
      : []
    : [
        ctx.spaceRoot,
        '/tmp',
        '/private/tmp',
        '/var/folders',
        '/private/var/folders',
        ...(ctx.allowedWrites ?? []),
      ];
  for (const t of targets) {
    if (t.value !== undefined && /^\/dev\/(null|stdout|stderr|tty|fd\/\d+)$/.test(t.value)) continue;
    const forms = pathForms(t, cwds, pctx);
    if (!forms) return ask(`It writes to a path that's only known when it runs (${t.raw}).`, 'write');
    for (const f of forms) {
      if (f.climbs) return ask(`It writes through a pattern that may leave the space (${t.raw}).`, 'write');
      if (!spellings(f.path, pctx).every((n) => roots.some((r) => inside(n, r))))
        return ask(`It writes outside the space (${t.raw}).`, 'write');
    }
  }
  return OK;
}

/** Every write target of a command is known and in a place the mode may write (the space, temp). */
export const writesInPlaces = (
  cmd: SimpleCommand,
  name: string | undefined,
  cwds: Cwds,
  ctx: PolicyContext,
): Allowed => writesAllowed(cmd, name, { cwds, ctx, recheck: () => OK });

/** Readers: no runtime words, and recursive ones don't sweep a folder that holds credentials. */
function readerAllowed(cmd: SimpleCommand, name: string, env: Env): Allowed {
  if ((!NO_PATHS.has(name) && anyRuntime(cmd.words)) || anyRuntime(cmd.reads))
    return ask(`${name} reads a path that's only known when it runs.`, 'read');
  const recursive =
    RECURSIVE_READERS.has(name) &&
    (name !== 'grep' && name !== 'egrep' && name !== 'fgrep' && name !== 'ls'
      ? true
      : cmd.words.some((w) => /^-[a-zA-Z]*[rR]|^--recursive$|^--dereference-recursive$/.test(w.value ?? '')));
  if (recursive) {
    const pctx = pathContext(env.ctx);
    const secrets = secretPaths(env.ctx);
    const roots = searchRoots(cmd, name);
    for (const w of roots) {
      const forms = pathForms(w, env.cwds, pctx);
      if (!forms) return ask(`${name} reads a folder that's only known when it runs.`, 'read');
      for (const f of forms)
        for (const s of secrets)
          if (spellings(f.path, pctx).some((n) => inside(s, n)))
            return ask(`${name} would read a folder that holds credentials (${w.raw}).`, 'read');
    }
    if (!roots.length && env.cwds.dirs.some((d) => secrets.some((s) => inside(s, d))))
      return ask(`${name} would read a folder that holds credentials.`, 'read');
  }
  const opts = values(cmd.words);
  if (name === 'rg' && opts.some((o) => o?.startsWith('--pre')))
    return ask('rg --pre runs a program on each file.', 'run');
  if ((name === 'fd' || name === 'fdfind') && opts.some((o) => /^(-x|-X|--exec|--exec-batch)/.test(o ?? '')))
    return ask('fd --exec runs a program on each match.', 'run');
  if (name === 'sysctl' && opts.some((o) => o === '-w' || o?.includes('=')))
    return ask('sysctl -w changes the system.', 'write');
  if (name === 'defaults' && opts[0] !== 'read' && opts[0] !== 'read-type' && opts[0] !== 'domains')
    return ask('defaults can change app preferences.', 'write');
  if (name === 'date' && opts.some((o) => o !== undefined && !o.startsWith('+') && !o.startsWith('-')))
    return ask('date with an operand may set the clock.', 'write');
  if (name === 'gzip' || name === 'gunzip') {
    if (!opts.some((o) => o === '-c' || o === '--stdout' || o === '-l' || o === '-t'))
      return ask(`${name} replaces files.`, 'write');
  }
  return writesAllowed(cmd, name, env);
}

// --- git -----------------------------------------------------------------------------------

// prettier-ignore
const GIT_READ = new Set([
  'status', 'log', 'show', 'diff', 'blame', 'annotate', 'grep', 'ls-files', 'ls-tree', 'rev-parse',
  'rev-list', 'describe', 'shortlog', 'cat-file', 'merge-base', 'name-rev', 'for-each-ref',
  'show-ref', 'show-branch', 'count-objects', 'check-ignore', 'check-attr', 'check-ref-format', 'var',
  'help', 'version', 'whatchanged', 'range-diff', 'diff-tree', 'diff-files', 'diff-index', 'cherry',
  'verify-commit', 'verify-tag',
]);
/** Options of read commands that write files or run programs from config. */
const GIT_READ_RISKY = /^(--output(=|$)|--ext-diff$|--textconv$|-O|--open-files-in-pager)/;
export const GIT_SAFE_GLOBALS: ReadonlySet<string> = new Set([
  '--no-pager',
  '-P',
  '--no-optional-locks',
  '--literal-pathspecs',
  '--no-replace-objects',
  '--version',
  '--help',
]);

/** The listing forms of subcommands that can also change things. */
function gitListing(sub: string, words: string[]): boolean {
  const flags = words.filter((w) => w.startsWith('-'));
  const ops = words.filter((w) => !w.startsWith('-'));
  switch (sub) {
    case 'branch': {
      const listing =
        /^(-a|-r|-l|--list|-v|-vv|--all|--remotes|--show-current|--contains|--no-contains|--merged|--no-merged|--sort=.*|--format=.*|--points-at|--color.*|--no-color|--column.*|--ignore-case|-i)$/;
      if (!flags.every((f) => listing.test(f))) return false;
      return (
        ops.length === 0 ||
        flags.some((f) => /^(-l|--list|--contains|--merged|--no-merged|--no-contains|--points-at)$/.test(f))
      );
    }
    case 'tag':
      return (
        flags.every((f) =>
          /^(-l|--list|-n\d*|--contains|--no-contains|--merged|--no-merged|--sort=.*|--format=.*|--points-at|--column.*)$/.test(
            f,
          ),
        ) &&
        (ops.length === 0 || flags.some((f) => /^(-l|--list|--contains|--points-at|--merged)$/.test(f)))
      );
    case 'remote':
      return words.length === 0 || (words.length === 1 && words[0] === '-v') || words[0] === 'get-url';
    case 'config':
      return (
        words.some((w) => /^(--get|--get-all|--get-regexp|--list|-l|get|list)$/.test(w)) &&
        !words.some((w) =>
          /^(--add|--unset|--unset-all|--replace-all|--rename-section|--remove-section|--edit|-e|set|unset|edit|--file|-f|--blob)$/.test(
            w,
          ),
        )
      );
    case 'stash':
      return ops[0] === 'list' || ops[0] === 'show';
    case 'worktree':
      return ops[0] === 'list';
    case 'reflog':
      return (
        ops.length === 0 ||
        ops[0] === 'show' ||
        ops[0] === 'list' ||
        ops[0] === 'exists' ||
        !['expire', 'delete', 'drop'].includes(ops[0]!)
      );
    case 'symbolic-ref':
      return ops.length === 1 && !flags.some((f) => f === '-d' || f === '--delete' || f === '-m');
    case 'submodule':
      return ops[0] === 'status' || ops[0] === 'summary';
    case 'notes':
      return ops[0] === 'show' || ops[0] === 'list';
    default:
      return false;
  }
}

/** Local commits: changes on the space's own branch that never reach the host. */
function gitLocal(sub: string, words: string[]): Allowed | undefined {
  switch (sub) {
    case 'add':
    case 'rm':
    case 'mv':
      return words.some((w) => w === '--chmod' || w.startsWith('--pathspec-from-file')) ? undefined : OK;
    case 'restore':
      return words.some((w) => w === '--source' || w.startsWith('--source=') || w.startsWith('-s'))
        ? undefined
        : OK;
    case 'commit': {
      const valued = new Set(['-m', '--message', '-F', '--file', '--fixup', '--squash']);
      const plain =
        /^(-a|--all|-s|--signoff|-q|--quiet|-v|--verbose|--amend|--no-edit|--allow-empty|--allow-empty-message|--dry-run|--short|--porcelain|--only|-o|--include|-i|--status|--no-status|-u.*|--untracked-files.*)$/;
      for (let i = 0; i < words.length; i++) {
        let w = words[i]!;
        if (w === '--') break;
        if (!w.startsWith('-')) continue;
        if (w.startsWith('--') && w.includes('=')) w = w.slice(0, w.indexOf('='));
        if (valued.has(w)) {
          if (!words[i]!.includes('=')) i++;
          continue;
        }
        // Bundled short flags: `-am "msg"`.
        if (/^-[a-zA-Z]{2,}$/.test(w)) {
          const flags = [...w.slice(1)];
          if (!flags.every((c) => 'asqvm'.includes(c))) return undefined;
          if (flags.includes('m')) i++;
          continue;
        }
        if (!plain.test(w)) return undefined;
      }
      return OK;
    }
    case 'stash': {
      const op = words.find((w) => !w.startsWith('-'));
      return op === undefined || ['push', 'save', 'pop', 'apply', 'list', 'show'].includes(op)
        ? OK
        : undefined;
    }
    case 'fetch': {
      // Names only: a URL or path as the remote could pick a transport that runs a program.
      const plain =
        /^(-p|--prune|-P|--prune-tags|--all|-t|--tags|-n|--no-tags|-q|--quiet|-v|--verbose|--dry-run|--unshallow|--depth=\d+|--deepen=\d+|--no-recurse-submodules|--progress|--no-progress)$/;
      for (let i = 0; i < words.length; i++) {
        const w = words[i]!;
        if (w === '--depth' || w === '--deepen') {
          if (!/^\d+$/.test(words[++i] ?? '')) return undefined;
        } else if (w.startsWith('-')) {
          if (!plain.test(w)) return undefined;
        } else if (!/^\+?[\w./-]+$/.test(w) || w.includes('..')) return undefined;
      }
      return OK;
    }
    case 'rebase':
    case 'merge':
    case 'cherry-pick':
    case 'revert':
    case 'am': {
      // Going on with, skipping or stopping what is already under way changes nothing new.
      const finishing = ['--continue', '--abort', '--skip', '--quit'];
      return words.length === 1 && finishing.includes(words[0]!) ? OK : undefined;
    }
    case 'reset': {
      const ops = words.filter((w) => !w.startsWith('-'));
      if (words.some((w) => w.startsWith('-') && w !== '--' && w !== '-q' && w !== '--quiet'))
        return undefined;
      const dash = words.indexOf('--');
      if (dash >= 0)
        return words.slice(0, dash).every((w) => w === 'HEAD' || w.startsWith('-')) ? OK : undefined;
      return ops.length === 0 || (ops.length === 1 && ops[0] === 'HEAD') ? OK : undefined;
    }
    default:
      return undefined;
  }
}

function gitAllowed(cmd: SimpleCommand, env: Env): Allowed {
  if (anyRuntime(cmd.words)) return ask('git with a part built at runtime can’t be checked.', 'other');
  const { sub, rest, globals } = gitSubcommand(cmd.args);
  for (let i = 0; i < globals.length; i++) {
    const g = globals[i]!;
    if (g === '-C') {
      const dir = cmd.words[i + 1];
      const forms = dir ? pathForms(dir, env.cwds, pathContext(env.ctx)) : undefined;
      const pctx = pathContext(env.ctx);
      if (!forms || !forms.every((f) => spellings(f.path, pctx).every((n) => inside(n, env.ctx.spaceRoot))))
        return ask('git -C points outside the space.', 'other');
      i++;
    } else if (!GIT_SAFE_GLOBALS.has(g)) return ask(`git ${g} changes how git runs.`, 'other');
  }
  if (sub === undefined) return OK;
  const words = rest as string[];
  if (GIT_READ.has(sub)) {
    if (words.some((w) => GIT_READ_RISKY.test(w) && !(sub !== 'grep' && w.startsWith('-O'))))
      return ask(`git ${sub} with that option writes a file or runs a program.`, 'run');
    return OK;
  }
  if (gitListing(sub, words)) return OK;
  if (READ_ONLY_MODES.includes(env.ctx.mode)) return ask(`git ${sub} changes the repository.`, 'write');
  const local = gitLocal(sub, words);
  if (local) return local;
  return ask(`git ${sub} isn’t on the list of git commands that run without asking.`, 'other');
}

// --- project scripts -----------------------------------------------------------------------

const hasScript = (env: Env, name: string | undefined) => !!name && (env.ctx.scripts ?? []).includes(name);

/** A dev tool run through a package manager, checked as if it ran directly. */
function devTool(words: Word[], cmd: SimpleCommand, via: string, env: Env): Allowed {
  const [first, ...rest] = words;
  if (!first?.value || !DEV_TOOLS.has(first.value))
    return ask(`${via} runs ${first?.raw ?? 'a program'}, which isn't a known project tool.`, 'run');
  return env.recheck(makeCommand(first, rest, { nested: cmd.nested, text: cmd.text, via }));
}

function npmAllowed(cmd: SimpleCommand, env: Env): Allowed {
  const words = cmd.words;
  let i = 0;
  const flag =
    /^(--silent|-s|-q|--quiet|--if-present|--workspaces|-ws|--include-workspace-root|--loglevel=\w+|--workspace=[\w@/.-]+)$/;
  while (i < words.length) {
    const v = words[i]!.value ?? '';
    if (v === '-w' || v === '--workspace') i += 2;
    else if (flag.test(v)) i++;
    else break;
  }
  const verb = words[i]?.value;
  const after = words.slice(i + 1);
  // npm reads `--flag` words after the script name as its own config, not the script's.
  const dash = after.findIndex((w) => w.value === '--');
  const npmPart = dash >= 0 ? after.slice(0, dash) : after;
  if (npmPart.some((w) => w.value?.startsWith('-') && !flag.test(w.value)))
    return ask('npm gets options that change how it runs.', 'run');
  if (verb === 'test' || verb === 't' || verb === 'tst')
    return hasScript(env, 'test') ? OK : ask('The project has no test script.', 'run');
  if (verb === 'start' || verb === 'stop' || verb === 'restart')
    return hasScript(env, verb) ? OK : ask(`The project has no ${verb} script.`, 'run');
  if (verb === 'run' || verb === 'run-script' || verb === 'rum' || verb === 'urn') {
    const script = after[0]?.value;
    return hasScript(env, script)
      ? OK
      : ask(`npm run ${after[0]?.raw ?? ''} isn't one of the project's scripts.`, 'run');
  }
  if (
    verb === 'ls' ||
    verb === 'list' ||
    verb === 'view' ||
    verb === 'why' ||
    verb === 'explain' ||
    verb === 'outdated'
  )
    return verb === 'view' || verb === 'outdated' ? ask(`npm ${verb} goes to the network.`, 'other') : OK;
  return ask(`npm ${verb ?? ''} isn’t one of the project's scripts.`, 'run');
}

function pnpmAllowed(cmd: SimpleCommand, env: Env): Allowed {
  const words = cmd.words;
  let i = 0;
  const flag =
    /^(-r|--recursive|-w|--workspace-root|--silent|-s|--parallel|--stream|--if-present|--aggregate-output|--no-bail|--reporter=\w+|--workspace-concurrency=\d+|--filter=\S+|--sequential|--resume-from=\S+|--report-summary)$/;
  while (i < words.length) {
    const v = words[i]!.value ?? '';
    if (v === '--filter' || v === '-F') i += 2;
    else if (v === '-C' || v === '--dir') {
      const dir = words[i + 1];
      const pctx = pathContext(env.ctx);
      const forms = dir ? pathForms(dir, env.cwds, pctx) : undefined;
      if (!forms || !forms.every((f) => spellings(f.path, pctx).every((n) => inside(n, env.ctx.spaceRoot))))
        return ask('pnpm --dir points outside the space.', 'run');
      i += 2;
    } else if (flag.test(v)) i++;
    else break;
  }
  const verb = words[i]?.value;
  const after = words.slice(i + 1);
  if (verb === 'run' || verb === 'run-script')
    return hasScript(env, after[0]?.value)
      ? OK
      : ask(`pnpm run ${after[0]?.raw ?? ''} isn't one of the project's scripts.`, 'run');
  if (verb === 'test' || verb === 't' || verb === 'start')
    return hasScript(env, verb === 't' ? 'test' : verb)
      ? OK
      : ask(`The project has no ${verb} script.`, 'run');
  if (verb === 'exec') return devTool(after, cmd, 'pnpm exec', env);
  if (verb === 'ls' || verb === 'list' || verb === 'why') return OK;
  if (hasScript(env, verb)) return OK;
  if (verb && DEV_TOOLS.has(verb)) return devTool(words.slice(i), cmd, 'pnpm', env);
  return ask(`pnpm ${verb ?? ''} isn’t one of the project's scripts.`, 'run');
}

function yarnAllowed(cmd: SimpleCommand, env: Env): Allowed {
  let words = cmd.words.filter((w) => w.value !== '--silent' && w.value !== '-s');
  if (words[0]?.value === 'workspace') words = words.slice(2);
  const verb = words[0]?.value;
  if (verb === 'run')
    return hasScript(env, words[1]?.value)
      ? OK
      : ask(`yarn run ${words[1]?.raw ?? ''} isn't one of the project's scripts.`, 'run');
  if (verb === 'exec') return devTool(words.slice(1), cmd, 'yarn exec', env);
  if (hasScript(env, verb)) return OK;
  if (verb && DEV_TOOLS.has(verb)) return devTool(words, cmd, 'yarn', env);
  return ask(`yarn ${verb ?? ''} isn’t one of the project's scripts.`, 'run');
}

function bunAllowed(cmd: SimpleCommand, env: Env): Allowed {
  const verb = cmd.words[0]?.value;
  if (verb === 'run')
    return hasScript(env, cmd.words[1]?.value)
      ? OK
      : ask(`bun run ${cmd.words[1]?.raw ?? ''} isn't one of the project's scripts.`, 'run');
  if (hasScript(env, verb)) return OK;
  return ask(`bun ${verb ?? ''} isn’t one of the project's scripts.`, 'run');
}

function npxAllowed(cmd: SimpleCommand, env: Env): Allowed {
  const words = cmd.words;
  const offline = words.some(
    (w) => w.value === '--no-install' || w.value === '--no' || w.value === '--offline',
  );
  const rest = words.filter((w) => !/^(--no-install|--no|--offline|-q|--quiet)$/.test(w.value ?? ''));
  // A project tool the space already has: npx runs that copy and downloads nothing.
  const tool = rest[0]?.value;
  const installed =
    !!tool && DEV_TOOLS.has(tool) && existsSync(path.join(env.ctx.spaceRoot, 'node_modules', '.bin', tool));
  if (!offline && !installed)
    return ask(
      'npx may download and run a package. Use pnpm exec or npx --no-install for local tools.',
      'run',
    );
  return devTool(rest, cmd, 'npx', env);
}

function turboAllowed(cmd: SimpleCommand, env: Env): Allowed {
  const words = cmd.words;
  const start = words[0]?.value === 'run' ? 1 : 0;
  const tasks: string[] = [];
  for (let i = start; i < words.length; i++) {
    const v = words[i]!.value!;
    if (v === '--') break;
    if (v === '-F' || v === '--filter') {
      i++;
      continue;
    }
    if (v.startsWith('-')) {
      if (/^--(graph|output-logs|log-prefix|cache-dir|profile|anon-profile)/.test(v) && v.includes('/'))
        return ask('turbo writes a file outside its usual places.', 'run');
      continue;
    }
    tasks.push(v);
  }
  if (!tasks.length) return ask('turbo without a task.', 'run');
  const unknown = tasks.find((t) => !hasScript(env, t.replace(/^[^#]*#/, '')));
  return unknown ? ask(`turbo task ${unknown} isn't one of the project's tasks.`, 'run') : OK;
}

// --- curl to this Mac -----------------------------------------------------------------------

/** Options of curl that take a value, and those that don't, that keep it on the request asked for. */
const CURL_VALUED = new Set([
  '-X',
  '--request',
  '-H',
  '--header',
  '-d',
  '--data',
  '--data-raw',
  '--data-binary',
  '--data-urlencode',
  '--json',
  '-A',
  '--user-agent',
  '-e',
  '--referer',
  '-b',
  '--cookie',
  '-w',
  '--write-out',
  '-m',
  '--max-time',
  '--connect-timeout',
  '--retry',
  '--retry-delay',
  '--retry-max-time',
  '-F',
  '--form',
  '-u',
  '--user',
  '--url',
]);
const CURL_PLAIN =
  /^(-s|--silent|-S|--show-error|-i|--include|-I|--head|-v|--verbose|-L|--location|-f|--fail|--fail-with-body|-k|--insecure|-G|--get|--compressed|-N|--no-buffer|--http1\.1|--http2|-g|--globoff|--no-progress-meter|--retry-all-errors|--fail-early)$/;
/** A URL on this Mac: localhost, 127.0.0.1, [::1] or 0.0.0.0, over http(s) or with no scheme. */
const LOOPBACK = /^(https?:\/\/)?(localhost|127\.0\.0\.1|\[::1\]|0\.0\.0\.0)(:\d{1,5})?([/?#].*)?$/i;

/**
 * curl to a server on this Mac (the space's dev server). Anything that writes a file, reads a
 * config, goes through a proxy or a socket, or leaves the Mac asks as before.
 */
function curlAllowed(cmd: SimpleCommand, ctx: PolicyContext): Allowed {
  const words = values(cmd.words) as string[];
  // Read-only sessions only read: no method or body that could change the server's data.
  const SENDS = /^(-X|--request|-d|--data.*|--json|-F|--form|-T|--upload-file)$/;
  if (READ_ONLY_MODES.includes(ctx.mode) && words.some((w) => SENDS.test(w.split('=')[0]!)))
    return ask('curl sends data, and this session only reads.', 'other');
  const away = ask('curl isn’t on the list of programs that run without asking.', 'other');
  let urls = 0;
  for (let i = 0; i < words.length; i++) {
    const w = words[i]!;
    const long = w.startsWith('--') && w.includes('=') ? w.slice(0, w.indexOf('=')) : w;
    if (CURL_VALUED.has(long)) {
      const value = long === w ? words[++i] : w.slice(w.indexOf('=') + 1);
      if (value === undefined) return away;
      if (long === '--url') {
        if (!LOOPBACK.test(value)) return away;
        urls++;
      }
    } else if (CURL_PLAIN.test(w) || (/^-[sSiIvLfkGNg]{2,}$/.test(w) && !w.startsWith('--'))) continue;
    else if (w.startsWith('-')) return away;
    else if (LOOPBACK.test(w)) urls++;
    else return away;
  }
  return urls ? OK : away;
}

const RUNNERS: Record<string, (cmd: SimpleCommand, env: Env) => Allowed> = {
  npm: npmAllowed,
  pnpm: pnpmAllowed,
  yarn: yarnAllowed,
  bun: bunAllowed,
  npx: npxAllowed,
  turbo: turboAllowed,
};

// --- the rule ------------------------------------------------------------------------------

/** Whether one command runs without asking. The refusal rules have already run on it. */
export function allowCommand(
  cmd: SimpleCommand,
  cwds: Cwds,
  ctx: PolicyContext,
  recheck: Env['recheck'],
): Allowed {
  const env: Env = { cwds, ctx, recheck };
  const risky = cmd.assigns.map((a) => a.split('=')[0]!).find((n) => RISKY_VARS.test(n));
  if (risky) return ask(`It sets ${risky}, which changes what programs run.`, 'run');

  if (cmd.name === '<redirect>') return writesAllowed(cmd, undefined, env);
  const name = programName(cmd);
  if (!name)
    return ask(
      `It runs ${cmd.name ?? 'a program built at runtime'}, a file rather than a known program.`,
      'run',
    );
  if (cmd.unresolved) return ask(`${name} gets options that can't be checked.`, 'run');
  if (cmd.runs === 'file') return ask(`It runs a script file (${cmd.text.slice(0, 80)}).`, 'run');

  const versionOnly =
    cmd.words.length === 1 && /^(--version|-v|-V|--help|-h|version)$/.test(cmd.words[0]!.value ?? '');
  if (versionOnly && VERSIONED.has(name)) return OK;

  if (name === 'git') return gitAllowed(cmd, env);
  if (READERS.has(name) || (['bash', 'sh', 'zsh'].includes(name) && cmd.runs === undefined))
    return readerAllowed(cmd, name, env);
  if (WRITERS.has(name)) {
    if (anyRuntime(cmd.words)) return ask(`${name} gets a path that's only known when it runs.`, 'write');
    return writesAllowed(cmd, name, env);
  }
  if (DEV_TOOLS.has(name) && name !== 'turbo') {
    if (READ_ONLY_MODES.includes(ctx.mode)) return ask(`${name} runs project code.`, 'run');
    if (name === 'playwright' && cmd.words[0]?.value !== 'test')
      return ask('playwright may install browsers.', 'run');
    return writesAllowed(cmd, name, env);
  }
  if (name === 'curl' && !anyRuntime(cmd.words)) {
    const local = curlAllowed(cmd, ctx);
    if (local.ok) return local;
  }
  const runner = RUNNERS[name];
  if (runner) {
    if (READ_ONLY_MODES.includes(ctx.mode) && !versionOnly) return ask(`${name} runs project code.`, 'run');
    if (anyRuntime(cmd.words)) return ask(`${name} gets a part that's only known when it runs.`, 'run');
    return runner(cmd, env);
  }
  return ask(`${name} isn’t on the list of programs that run without asking.`, 'other');
}
