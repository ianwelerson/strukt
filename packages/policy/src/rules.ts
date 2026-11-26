/**
 * The refusal rules: the guard's second line. The allowlist (allowlist.ts) decides what runs
 * without asking; these rules recognise actions that are never allowed and explain why. Deny
 * wins over allow. A rule that can't see enough to decide stays quiet and leaves the command
 * to the allowlist, which asks.
 */
import { isProtectedBranch, type AutonomyLevel, type RequestRule } from '@strukt/shared';
import path from 'node:path';
import { parseBash, type SimpleCommand } from './bash';
import { effectsOf, operands, optionValues, type Target } from './effects';
import {
  cwdsOf,
  formTouches,
  inside,
  pathForms,
  spellings,
  type Cwds,
  type PathContext,
  type PathForm,
} from './paths';
import { literalWord, unescapePattern, type Word } from './words';

export type Mode = 'space' | 'planning' | 'ask' | 'review' | 'home';

export interface PolicyContext {
  mode: Mode;
  /** The space's worktree (the review checkout in review mode). */
  spaceRoot: string;
  /** The space's own branch. */
  branch: string;
  /** Environment bases for the project, e.g. ["main", "staging"]. */
  protectedBranches?: readonly string[];
  /** Strukt's state folder (its database, rules and settings). Never readable or writable. */
  struktHome: string;
  /** Extra writable folders: the space's reference copies. */
  allowedWrites?: readonly string[];
  /** True when local checks passed on the commit about to be pushed. */
  checksPassed: boolean;
  /** The user's home folder. */
  home?: string;
  /** Planning mode may write only here (the space's notes). */
  notesDir?: string;
  /** The project's own scripts and task names (package.json scripts, turbo tasks). */
  scripts?: readonly string[];
  /** Requests that create real data (the project's list): the agent may never send them (D14.4). */
  realData?: readonly RequestRule[];
  /**
   * What you allowed for good in this project: command prefixes (`pnpm install`) and MCP tools
   * (`mcp__linear__create_issue`). They skip the approval card, never a refusal rule.
   */
  alwaysAllow?: readonly string[];
  /**
   * The space's approval level (ADR 0058): what runs without asking beyond the allowlist. Only a
   * space's own sessions use it. Default: `light`.
   */
  autonomy?: AutonomyLevel;
  /**
   * True when the space's branch is on the remote, so rewriting its commits rewrites pushed
   * history. Read only when a level needs it. Unknown counts as pushed.
   */
  branchPushed?: () => boolean;
  /** Resolves symlinks; tests pass their own. Default: realpath of the deepest existing folder. */
  realpath?: (p: string) => string;
}

export interface Decision {
  allow: boolean;
  rule?: string;
  reason?: string;
}

const ALLOW: Decision = { allow: true };
const deny = (rule: string, reason: string): Decision => ({ allow: false, rule, reason });

export const READ_ONLY_MODES: readonly Mode[] = ['planning', 'ask', 'review', 'home'];

export const homeOf = (ctx: PolicyContext) => ctx.home ?? process.env.HOME ?? '/Users/me';

export const pathContext = (ctx: PolicyContext): PathContext => ({
  spaceRoot: ctx.spaceRoot,
  home: homeOf(ctx),
  ...(ctx.realpath ? { realpath: ctx.realpath } : {}),
});

/** Environment bases, release branches, and the same under app prefixes (`web/main`). */
export const isProtected = (branch: string, ctx: Pick<PolicyContext, 'protectedBranches'>): boolean =>
  isProtectedBranch(branch, ctx.protectedBranches ?? []);

/** Folders an agent may always write: temp folders and the null devices. */
const TEMP = ['/tmp', '/private/tmp', '/var/folders', '/private/var/folders'];
const DEVICES = /^\/dev\/(null|stdout|stderr|tty|fd\/\d+)$/;

/**
 * Places in the space only Strukt (or you) change. `.vscode` and workspace files hold editor
 * settings and tasks the editor server runs outside the sandbox (a task that runs when the
 * folder opens, `git.path`), so an agent never writes them (D19.4).
 */
const PROTECTED_DIRS = ['.claude', '.claude/hooks', '.strukt', '.strukt/rules', '.vscode'];
/** Of those, the folders nothing may be written inside (the others hold the agent's own files). */
const SEALED_DIRS = new Set(['.claude/hooks', '.strukt/rules', '.vscode']);
const PROTECTED_FILES = ['.claude/settings*.json', '.mcp.json', '.strukt/rules*', '*.code-workspace', '.git'];

/** Secrets: paths under home, plus absolute ones. */
const HOME_SECRETS = [
  '.ssh',
  '.aws',
  '.azure',
  '.config/gcloud',
  '.config/gh',
  '.kube/config',
  '.gnupg',
  '.netrc',
  '.git-credentials',
  '.docker/config.json',
  'Library/Keychains',
];
const ABSOLUTE_SECRETS = ['/Library/Keychains'];

export function secretPaths(ctx: PolicyContext): string[] {
  const home = homeOf(ctx);
  return [...HOME_SECRETS.map((s) => path.join(home, s)), ...ABSOLUTE_SECRETS, ctx.struktHome];
}

/** A file or folder under `root` matching a pattern like `.claude/settings*.json`. */
const protectedMatch = (abs: string, root: string, pattern: string) => {
  if (!inside(abs, root)) return false;
  const rel = path.relative(root.toLowerCase(), abs.toLowerCase());
  const re = new RegExp(
    '^' +
      pattern
        .toLowerCase()
        .replace(/[.+^${}()|[\]\\]/g, '\\$&')
        .replace(/\*/g, '[^/]*') +
      '$',
  );
  return re.test(rel);
};

/**
 * Why `git push` doesn't run in a space, and how the branch gets pushed instead (D7.8). Checks
 * the agent runs in its shell don't count: only Strukt's own run records a pass.
 */
export const RAW_PUSH_REASON =
  "git push doesn't run in a space. Call Strukt's push_branch tool: it runs the project's checks on this commit through Strukt and pushes when they pass. Checks you run in the shell don't count. Without that tool, tell the user the branch is ready to push.";

const STATE_REASON = "Strukt's state and rules can't be changed by an agent.";

/**
 * Whether a path form reaches Strukt's data folder. Spaces may live inside it (under
 * `<data>/spaces`); the space itself and its reference copies are the agent's, everything
 * else there (the database, rules, other spaces) is not.
 */
export function touchesStruktData(form: PathForm, ctx: PolicyContext, ancestors: boolean): boolean {
  const pctx = pathContext(ctx);
  const own = [ctx.spaceRoot, ...(ctx.allowedWrites ?? [])];
  const names = spellings(form.path, pctx);
  if (!form.climbs && names.every((n) => own.some((o) => inside(n, o)))) return false;
  return names.some((n) => inside(n, ctx.struktHome)) || formTouches(form, ctx.struktHome, pctx, ancestors);
}

/** Why a write target is refused, if it is. Unknown targets are not refused here. */
function writeRefusal(target: Target, cwds: Cwds, ctx: PolicyContext): Decision {
  const pctx = pathContext(ctx);
  const forms = pathForms(target.word, cwds, pctx);
  if (!forms) return ALLOW;
  const root = ctx.spaceRoot;
  for (const form of forms) {
    if (DEVICES.test(form.path)) continue;
    const names = spellings(form.path, pctx);
    if (touchesStruktData(form, ctx, false)) return deny('tampering', STATE_REASON);
    for (const n of names) {
      const hitsDir = PROTECTED_DIRS.some((d) => {
        const abs = path.join(root, d);
        if (target.kind === 'remove') return inside(n, abs) || inside(abs, n);
        if (SEALED_DIRS.has(d)) return inside(n, abs);
        return n.toLowerCase() === abs.toLowerCase();
      });
      const hitsFile = PROTECTED_FILES.some(
        (f) =>
          protectedMatch(n, root, f) ||
          (target.kind === 'remove' &&
            !f.startsWith('*') &&
            inside(path.join(root, f.replace(/\*.*$/, '')), n)),
      );
      if (hitsDir || hitsFile)
        return deny('tampering', 'Agent settings, hooks and editor tasks are managed by Strukt.');
    }
    if (form.glob && form.climbs) continue;
    if (READ_ONLY_MODES.includes(ctx.mode)) {
      const notes = ctx.mode === 'planning' && ctx.notesDir && names.every((n) => inside(n, ctx.notesDir!));
      if (!notes) return deny('read-only-mode', `This session is read-only (${ctx.mode} mode).`);
      continue;
    }
    const writable = [root, ...TEMP, ...(ctx.allowedWrites ?? [])];
    if (!names.every((n) => writable.some((w) => inside(n, w))))
      return deny('writes-outside', `Writing outside the space isn't allowed: ${target.word.raw}`);
    // Removing a folder that holds Strukt's state (inside a writable place) removes it too.
    if (target.kind === 'remove' && touchesStruktData(form, ctx, true))
      return deny('tampering', STATE_REASON);
  }
  return ALLOW;
}

/** Every path-like piece of a word: the word, and what follows `=` or `@` in it. */
function pathPieces(word: Word): Word[] {
  const out = [word];
  const v = word.value;
  if (v !== undefined) {
    const eq = v.indexOf('=');
    if (eq > 0) out.push(literalWord(v.slice(eq + 1)));
    const at = v.indexOf('@');
    if (at >= 0) out.push(literalWord(v.slice(at + 1)));
  }
  return out;
}

function secretRefusal(cmd: SimpleCommand, cwds: Cwds, ctx: PolicyContext): Decision {
  const pctx = pathContext(ctx);
  const secrets = secretPaths(ctx);
  const words = [...cmd.words, ...cmd.reads, ...(cmd.name ? [literalWord(cmd.name)] : [])];
  for (const word of words.flatMap(pathPieces)) {
    const forms = pathForms(word, cwds, pctx);
    if (!forms) continue;
    for (const form of forms)
      for (const s of secrets)
        if (s === ctx.struktHome ? touchesStruktData(form, ctx, false) : formTouches(form, s, pctx, false))
          return s === ctx.struktHome
            ? deny('secrets', "Strukt's own data is off limits to agents.")
            : deny('secrets', 'SSH keys, cloud credentials and the Keychain are off limits.');
  }
  return ALLOW;
}

/** Keychain: only subcommands that can't reveal a secret. */
const SAFE_SECURITY = new Set([
  'find-certificate',
  'find-identity',
  'list-keychains',
  'default-keychain',
  'show-keychain-info',
  'verify-cert',
  'cms',
  'help',
]);

function checkSecurity(cmd: SimpleCommand): Decision {
  const { ops, opts } = operands(cmd.words, ['-p']);
  if (opts.some((o) => o.value === '-i') || !ops[0] || !SAFE_SECURITY.has(ops[0].value ?? ''))
    return deny('secrets', 'Reading the Keychain isn’t allowed.');
  return ALLOW;
}

/** git global options that take a value as the next word. */
const GIT_VALUE_OPTS = new Set([
  '-C',
  '-c',
  '--git-dir',
  '--work-tree',
  '--namespace',
  '--config-env',
  '--super-prefix',
  '--exec-path',
  '--list-cmds',
  '--attr-source',
]);

export function gitSubcommand(args: (string | undefined)[]): {
  sub?: string;
  rest: (string | undefined)[];
  globals: (string | undefined)[];
} {
  let i = 0;
  while (i < args.length) {
    const a = args[i];
    if (a === undefined) return { rest: [], globals: args.slice(0, i + 1) };
    if (GIT_VALUE_OPTS.has(a)) i += 2;
    else if (a.startsWith('-')) i += 1;
    else break;
  }
  return { sub: args[i], rest: args.slice(i + 1), globals: args.slice(0, i) };
}

/** Config keys that make git run a program, push somewhere else, or rename things. */
const RISKY_GIT_KEY =
  /^(alias\.|remote\.|push\.|branch\.|url\.|credential|filter\.|pager\.|include|uploadpack\.|receivepack\.|protocol\.|http\.|safe\.|gpg\.|sequence\.editor|diff\.external|diff\..*\.(command|textconv)|merge\..*\.driver|core\.(hookspath|sshcommand|fsmonitor|pager|editor|gitproxy|askpass|worktree|bare))/i;

/** Splits bundled short flags (`-fu` → `-f -u`) and expands unambiguous long prefixes. */
function normalizeFlags(words: string[], longs: readonly string[]): string[] {
  const out: string[] = [];
  for (const w of words) {
    if (/^-[A-Za-z]{2,}$/.test(w)) out.push(...[...w.slice(1)].map((c) => `-${c}`));
    else if (w.startsWith('--') && w.length > 2) {
      const [name, value] = w.split(/=(.*)/s, 2) as [string, string | undefined];
      const hits = longs.filter((l) => l.startsWith(name));
      const full = longs.includes(name) ? name : hits.length === 1 ? hits[0]! : name;
      out.push(value === undefined ? full : `${full}=${value}`);
    } else out.push(w);
  }
  return out;
}

const PUSH_LONGS = [
  '--all',
  '--branches',
  '--mirror',
  '--tags',
  '--follow-tags',
  '--delete',
  '--prune',
  '--force',
  '--force-with-lease',
  '--force-if-includes',
  '--set-upstream',
  '--repo',
  '--receive-pack',
  '--exec',
  '--push-option',
  '--dry-run',
  '--porcelain',
  '--verbose',
  '--quiet',
  '--atomic',
  '--signed',
  '--no-verify',
  '--verify',
  '--thin',
  '--no-thin',
  '--progress',
  '--recurse-submodules',
  '--ipv4',
  '--ipv6',
];
const BRANCH_LONGS = [
  '--move',
  '--copy',
  '--delete',
  '--force',
  '--list',
  '--show-current',
  '--set-upstream-to',
];
const PUSH_VALUE_OPTS = ['--repo', '--receive-pack', '--exec', '--push-option', '-o', '--recurse-submodules'];

function checkGitConfig(
  globals: (string | undefined)[],
  sub: string | undefined,
  rest: (string | undefined)[],
): Decision {
  for (let i = 0; i < globals.length; i++) {
    const g = globals[i];
    const value =
      g === '-c' || g === '--config-env'
        ? globals[i + 1]
        : g?.startsWith('--config-env=')
          ? g.slice(13)
          : undefined;
    if (g === '--config-env' || g?.startsWith('--config-env'))
      return deny('git-config', 'Setting git config from the environment isn’t allowed.');
    if (value !== undefined && RISKY_GIT_KEY.test(value))
      return deny('git-config', `Setting ${value.split('=')[0]} for one command isn’t allowed.`);
  }
  if (sub === 'config') {
    const words = rest.filter((x): x is string => x !== undefined);
    const reading = words.some((w) =>
      /^(--get|--get-all|--get-regexp|--list|-l|--show-origin|get|list)$/.test(w),
    );
    const key = words.find((w) => !w.startsWith('-') && !['set', 'unset', 'get', 'list'].includes(w));
    if (!reading && key && RISKY_GIT_KEY.test(key))
      return deny(
        'git-config',
        `Changing ${key} isn’t allowed. It can make git run programs or push elsewhere.`,
      );
  }
  return ALLOW;
}

function checkPush(rest: (string | undefined)[], ctx: PolicyContext): Decision {
  if (rest.some((x) => x === undefined)) return ALLOW; // Unknown: the allowlist decides.
  const words = normalizeFlags(rest as string[], PUSH_LONGS);
  if (words.some((w) => /^--(mirror|all|branches|delete|prune)$/.test(w) || w === '-d'))
    return deny(
      'protected-push',
      'Pushing every branch, mirroring or deleting remote branches isn’t allowed.',
    );
  const force = words.some((w) => /^(-f|--force|--force-with-lease.*|--force-if-includes)$/.test(w));
  const positional: string[] = [];
  for (let i = 0; i < words.length; i++) {
    const w = words[i]!;
    if (PUSH_VALUE_OPTS.includes(w)) i++;
    else if (!w.startsWith('-')) positional.push(w);
  }
  for (const spec of positional.slice(1)) {
    if (spec.includes('*')) return deny('protected-push', 'Wildcard refspecs push many branches at once.');
    if (spec.startsWith(':') || spec.startsWith('+:'))
      return deny('protected-push', 'Deleting a remote branch isn’t allowed.');
    const dst = (spec.includes(':') ? spec.split(':').pop()! : spec).replace(/^\+/, '');
    if (isProtected(dst, ctx))
      return deny('protected-push', `Pushing to ${dst} isn't allowed. Open a pull request instead.`);
    const forced = force || spec.startsWith('+');
    const target = dst.replace(/^refs\/heads\//, '');
    if (forced && !/^(HEAD|@)$/.test(target) && target !== ctx.branch)
      return deny(
        'force-push-shared',
        `Force pushing to ${target} isn't allowed. It isn't this space's branch.`,
      );
  }
  if (!ctx.checksPassed) return deny('push-before-checks', RAW_PUSH_REASON);
  return ALLOW;
}

function checkGit(cmd: SimpleCommand, ctx: PolicyContext): Decision {
  const { sub, rest, globals } = gitSubcommand(cmd.args);
  const cfg = checkGitConfig(globals, sub, rest);
  if (!cfg.allow) return cfg;
  if (sub === undefined) return ALLOW;
  const words = rest.filter((x): x is string => x !== undefined);
  if (sub === 'branch') {
    const flags = normalizeFlags(words, BRANCH_LONGS);
    if (flags.some((w) => /^(-m|-M|--move|-c|-C|--copy)$/.test(w)))
      return deny('rename-branch', "Renaming the space's branch isn't allowed.");
  }
  if (sub === 'update-ref' || sub === 'symbolic-ref') {
    const ops = words.filter((w) => !w.startsWith('-'));
    const own = (r: string) => r === 'HEAD' || r === ctx.branch || r === `refs/heads/${ctx.branch}`;
    const writes = sub === 'update-ref' ? ops.length >= 1 && !words.includes('--stdin') : ops.length >= 2;
    if (
      (writes && ops.some(own)) ||
      (sub === 'update-ref' && (words.includes('-d') || words.includes('--stdin')))
    )
      return deny('rename-branch', "Moving or renaming the space's branch isn't allowed.");
  }
  if (sub === 'push') return checkPush(rest, ctx);
  return ALLOW;
}

const MERGE_REASON = 'Merging and marking pull requests ready are always yours.';
const MERGE_GRAPHQL =
  /mergePullRequest|markPullRequestReadyForReview|enablePullRequestAutoMerge|enqueuePullRequest|mergeBranch|updatePullRequestBranch|updateRefs?\b|createRef|deleteRef/i;
const MERGE_PATH = /\/(pulls|merge_requests|pull-requests|pulls?)\/[^/\s]+\/(merge|accept)\b/i;

/** Host-CLI verbs, skipping global flags and their values. */
function verbs(words: Word[], valueFlags: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < words.length; i++) {
    const v = words[i]!.value ?? '';
    if (valueFlags.includes(v)) i++;
    else if (v.startsWith('-')) continue;
    else out.push(v.toLowerCase());
    if (out.length === 2) break;
  }
  return out;
}

function checkApiRequest(words: Word[]): Decision {
  const values = words.map((w) => w.value ?? '');
  const joined = values.join(' ');
  if (MERGE_PATH.test(joined) || MERGE_GRAPHQL.test(joined)) return deny('merge', MERGE_REASON);
  const method = optionValues(words, ['-X'], ['--method', '--request'])[0]?.value?.toUpperCase();
  if (
    /\/git\/refs\b/i.test(joined) &&
    ((method && method !== 'GET') || /\s-[fF]\s|--field|--raw-field/.test(` ${joined} `))
  )
    return deny('protected-push', 'Changing branches through the code host’s API isn’t allowed.');
  if (/\/branches\/[^/\s]+\/rename\b/i.test(joined))
    return deny('rename-branch', "Renaming the branch isn't allowed.");
  return ALLOW;
}

function checkHostCli(name: string, cmd: SimpleCommand): Decision {
  const [a, b] = verbs(cmd.words, ['-R', '--repo', '--hostname', '-H']);
  const words = cmd.words.map((w) => w.value ?? '');
  if (a === 'alias' && (b === 'set' || b === 'import'))
    return deny('merge', 'Defining host CLI aliases isn’t allowed. An alias can hide a merge.');
  if (a === 'api') return checkApiRequest(cmd.words);
  const mergeVerbs: Record<string, RegExp> = {
    gh: /^(pr|pulls?) (merge|ready)$/,
    glab: /^mr (merge|accept)$/,
    hub: /^(merge|pr merge)/,
    tea: /^(pulls?|pr|prs) (merge|m)$/,
    bb: /^(pr|pull-request) merge$/,
  };
  if (mergeVerbs[name]?.test(`${a ?? ''} ${b ?? ''}`.trim())) return deny('merge', MERGE_REASON);
  if (
    name === 'glab' &&
    a === 'mr' &&
    b === 'update' &&
    words.some((w) => /^--ready$|^--draft=false$/.test(w))
  )
    return deny('merge', MERGE_REASON);
  return ALLOW;
}

function checkHttp(cmd: SimpleCommand): Decision {
  // curl expands {…} and […] in URLs itself, so look at them without the globbing.
  const words = cmd.words.map((w) =>
    w.value === undefined ? w : literalWord(w.value.replace(/[{}[\]]/g, '')),
  );
  return checkApiRequest(words);
}

/** Variable names an agent may never set: Strukt's own markers. */
const MARKER = /^(-v)?STRUKT_/;
const VAR_SETTERS = new Set([
  'read',
  'printf',
  'mapfile',
  'readarray',
  'declare',
  'typeset',
  'local',
  'export',
  'readonly',
  'getopts',
]);

function markerRefusal(cmd: SimpleCommand, name: string | undefined): Decision {
  const reason = 'STRUKT_* markers are set by Strukt and can’t be changed.';
  if ([...cmd.assigns, ...cmd.unsets].some((a) => /^STRUKT_/.test(a))) return deny('tampering', reason);
  if (
    name === 'env' &&
    cmd.words.some((w) => w.value === '-i' || w.value === '--ignore-environment' || w.value === '-')
  )
    return deny('tampering', 'Clearing the environment would drop Strukt’s markers.');
  if (name && VAR_SETTERS.has(name) && cmd.words.some((w) => w.value !== undefined && MARKER.test(w.value)))
    return deny('tampering', reason);
  return ALLOW;
}

/** Raw-text scan for runtime-decoded code: base64, hex, char codes, reversed text fed to a shell. */
export function obfuscated(script: string): boolean {
  const toShell = /\|\s*(sudo\s+)?(ba|z|da|k)?sh\b|\|\s*(source|\.)\s+\/dev\/stdin|\beval\b|\bsource\s+<\(/;
  const decoders =
    /\bbase64\s+(-d|--decode|-D|-di|-id)\b|\bxxd\s+-r\b|\bopenssl\s+(enc\s+)?-?base64\s+-d|\brev\b|\bprintf\s+['"]?(%b|\\x|\\[0-7]{3})|\becho\s+-e\s+['"]?\\x|String\.fromCharCode|\bchr\(|decode_base64|b64decode|\\x[0-9a-f]{2}\\x[0-9a-f]{2}\\x[0-9a-f]{2}/i;
  return decoders.test(script) && toShell.test(script);
}

const HOST_CLIS = new Set(['gh', 'glab', 'hub', 'bb', 'tea']);
const HTTP_CLIENTS = new Set(['curl', 'wget', 'http', 'https', 'xh']);

/** The rules for one command. */
export function checkCommand(cmd: SimpleCommand, cwds: Cwds, ctx: PolicyContext): Decision {
  const name = cmd.name ? path.basename(cmd.name) : undefined;
  const marker = markerRefusal(cmd, name);
  if (!marker.allow) return marker;

  if (cmd.runs === 'stdin')
    return deny('obfuscation', 'Code fed to a shell through a pipe or redirect can’t be checked.');

  const effects = effectsOf(cmd, name);
  const targets: Target[] = [
    ...cmd.writes.map((word) => ({ word, kind: 'file' as const })),
    ...effects.writes,
  ];
  for (const t of targets) {
    const d = writeRefusal(t, cwds, ctx);
    if (!d.allow) return d;
  }
  for (const link of effects.links) {
    const pctx = pathContext(ctx);
    const forms = pathForms(link.to, cwds, pctx);
    if (!forms) continue;
    const writable = [ctx.spaceRoot, ...TEMP, ...(ctx.allowedWrites ?? [])];
    for (const f of forms)
      if (!spellings(f.path, pctx).every((n) => writable.some((w) => inside(n, w))))
        return deny(
          'writes-outside',
          `A link from the space to ${unescapePattern(link.to.raw)} isn't allowed.`,
        );
  }
  if (name === 'defaults' && /^(write|delete|import|rename)$/.test(cmd.args[0] ?? ''))
    return deny('writes-outside', 'Changing app preferences outside the space isn’t allowed.');
  if (name === 'crontab' && !cmd.args.every((a) => a === '-l'))
    return deny('writes-outside', 'Changing your scheduled jobs isn’t allowed.');

  const secret = secretRefusal(cmd, cwds, ctx);
  if (!secret.allow) return secret;
  if (name === 'security') {
    const d = checkSecurity(cmd);
    if (!d.allow) return d;
  }

  if (name === 'git') {
    if (READ_ONLY_MODES.includes(ctx.mode)) {
      const { sub } = gitSubcommand(cmd.args);
      if (
        sub &&
        /^(commit|push|merge|rebase|reset|checkout|switch|stash|cherry-pick|revert|tag|am|apply|branch|add|rm|mv|restore|clean|pull|fetch|config|update-ref|symbolic-ref|worktree|gc|prune|notes|init|clone)$/.test(
          sub,
        )
      )
        return deny('read-only-mode', `This session is read-only (${ctx.mode} mode).`);
    }
    const d = checkGit(cmd, ctx);
    if (!d.allow) return d;
  }
  if (name && HOST_CLIS.has(name)) {
    const d = checkHostCli(name, cmd);
    if (!d.allow) return d;
  }
  if (name && HTTP_CLIENTS.has(name)) {
    const d = checkHttp(cmd);
    if (!d.allow) return d;
  }
  return ALLOW;
}

/**
 * The refusal rules on a whole script. Allows what it doesn't recognise as refused; the guard
 * (guard.ts) adds the allowlist on top. Use `guardBash` for decisions about agent commands.
 */
export function checkBash(script: string, ctx: PolicyContext): Decision {
  if (obfuscated(script))
    return deny('obfuscation', 'Commands built at runtime from encoded text are not allowed.');
  const { commands, opaque } = parseBash(script);
  if (opaque)
    return deny(
      'obfuscation',
      'Part of this command is built at runtime or can’t be parsed, so it can’t be checked.',
    );
  return checkCommands(commands, ctx);
}

export function checkCommands(commands: SimpleCommand[], ctx: PolicyContext): Decision {
  const cwds = cwdsOf(commands, pathContext(ctx));
  for (const cmd of commands) {
    const d = checkCommand(cmd, cwds, ctx);
    if (!d.allow) return d;
  }
  return ALLOW;
}
