/**
 * Approval levels (ADR 0058): what a space's agent runs without asking, on top of the allowlist.
 *
 * - `light` (Ask often): the allowlist alone, plus big deletes ask.
 * - `medium` (Ask for risky): everyday dev work runs too (installs, other languages' tools,
 *   scripts in the space, branch and history work on the space's own branch, GET requests,
 *   Docker reads, local databases). Big deletes, history rewrites of pushed commits, sending
 *   data to other hosts and anything outside the space still ask.
 * - `full` (Don't ask): every command in the space runs. Programs that leave the sandbox (sudo,
 *   open, ssh, Docker containers, other processes) still ask.
 *
 * Levels only turn asks into runs. The refusal rules (rules.ts) run first at every level and the
 * OS sandbox holds the same limits, so nothing here can allow what they refuse.
 */
import type { AutonomyLevel } from '@strukt/shared';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { programName, RISKY_VARS, writesInPlaces, GIT_SAFE_GLOBALS } from './allowlist';
import type { SimpleCommand } from './bash';
import { effectsOf, operands } from './effects';
import { inside, pathForms, spellings, type Cwds } from './paths';
import { gitSubcommand, pathContext, type PolicyContext } from './rules';
import { literalWord, type Word } from './words';

export type { AutonomyLevel } from '@strukt/shared';

/** The level that applies: levels are for a space's own sessions only. */
export const levelOf = (ctx: PolicyContext): AutonomyLevel =>
  ctx.mode === 'space' ? (ctx.autonomy ?? 'light') : 'light';

/** Folders that only hold what a build, an install or a tool cache makes again. */
// prettier-ignore
const REBUILT = new Set([
  'node_modules', 'dist', 'build', 'out', 'coverage', '.next', '.nuxt', '.output', '.svelte-kit',
  '.turbo', '.cache', '.parcel-cache', '.vite', '.expo', '.angular', 'storybook-static', 'target',
  '__pycache__', '.pytest_cache', '.mypy_cache', '.ruff_cache', '.tox', '.venv', 'venv', '.gradle',
  'tmp', '.tmp', 'temp', '.eslintcache', 'playwright-report', 'test-results', '.docusaurus',
  'DerivedData', '.build', 'vendor',
]);
const TEMP = ['/tmp', '/private/tmp', '/var/folders', '/private/var/folders'];

const known = (words: Word[]) => words.every((w) => w.forms !== undefined);
const vals = (words: Word[]) => words.map((w) => w.value ?? '');

/** True when every spelling of the word is a path inside the space. */
function inSpace(word: Word, cwds: Cwds, ctx: PolicyContext): boolean {
  const pctx = pathContext(ctx);
  const forms = pathForms(word, cwds, pctx);
  return (
    !!forms &&
    forms.every(
      (f) =>
        !f.climbs &&
        spellings(f.path, pctx).every((n) => inside(n, ctx.spaceRoot) || TEMP.some((t) => inside(n, t))),
    )
  );
}

/** A folder a build or install makes again, or a temp folder: deleting it loses nothing. */
function rebuilt(word: Word, cwds: Cwds, ctx: PolicyContext): boolean {
  const pctx = pathContext(ctx);
  const forms = pathForms(word, cwds, pctx);
  if (!forms) return false;
  return forms.every((f) => {
    if (f.climbs) return false;
    const names = spellings(f.path, pctx);
    // The space first: a space can itself sit in a temp folder, and its own folders still count.
    if (!names.some((n) => inside(n, ctx.spaceRoot)))
      return names.every((n) => TEMP.some((t) => inside(n, t)));
    const rel = path.relative(ctx.spaceRoot, f.glob ?? f.path);
    if (!rel || rel.startsWith('..')) return false;
    return rel.split('/').some((seg) => REBUILT.has(seg));
  });
}

/**
 * Why a command deletes a lot, if it does: a recursive `rm` or a `find -delete` on anything but
 * rebuilt folders. Asks at Ask often and Ask for risky, even where the allowlist would let it run.
 */
export function bigDelete(cmd: SimpleCommand, cwds: Cwds, ctx: PolicyContext): string | undefined {
  const name = programName(cmd);
  if (name === 'rm') {
    const { opts, ops } = operands(cmd.words);
    const recursive = opts.some((o) => /^-[a-zA-Z]*[rR]|^--recursive$/.test(o.value ?? ''));
    if (!recursive) return undefined;
    const hit = ops.find((w) => !rebuilt(w, cwds, ctx));
    return hit ? `It deletes ${hit.raw} and everything in it.` : undefined;
  }
  if (name === 'find') {
    const removes = effectsOf(cmd, 'find').writes.filter((t) => t.kind === 'remove');
    const hit = removes.find((t) => !rebuilt(t.word, cwds, ctx));
    return hit ? `find -delete removes every match under ${hit.word.raw}.` : undefined;
  }
  return undefined;
}

// --- Ask for risky --------------------------------------------------------------------------

/** Words that run code given inline, which the guard can't read. */
const INLINE_CODE = /^(-e|-p|--eval|--print|-c|-E|-r|--command)$/;

/** Programs that run a script file: allowed when the file is in the space. */
const SCRIPT_RUNNERS = /^(node|tsx|ts-node|bun|deno|python[\d.]*|ruby|perl|php|bash|sh|zsh)$/;

/** Python modules that are tools a project runs. */
// prettier-ignore
const PY_MODULES = new Set([
  'pytest', 'unittest', 'venv', 'mypy', 'black', 'ruff', 'isort', 'flake8', 'pylint', 'coverage',
  'doctest', 'compileall', 'build', 'tox', 'nox', 'json.tool', 'http.server', 'pyright', 'django',
  'uvicorn', 'alembic',
]);

/** Linters, formatters and test runners of other ecosystems. They work on the space's files. */
// prettier-ignore
const TOOLS = new Set([
  'pytest', 'py.test', 'ruff', 'black', 'isort', 'flake8', 'pylint', 'mypy', 'pyright', 'coverage',
  'tox', 'nox', 'rspec', 'rubocop', 'rake', 'gofmt', 'goimports', 'golangci-lint', 'staticcheck',
  'rustfmt', 'shellcheck', 'shfmt', 'swiftlint', 'swiftformat', 'ktlint', 'clang-format', 'taplo',
  'markdownlint', 'markdownlint-cli2', 'yamllint', 'hadolint', 'actionlint', 'phpunit', 'phpstan',
]);

/** CLIs that deploy, publish or change cloud resources: always yours at this level. */
// prettier-ignore
const OUTWARD_BINS = new Set([
  'vercel', 'netlify', 'firebase', 'wrangler', 'sst', 'serverless', 'sls', 'cdk', 'pulumi',
  'terraform', 'fly', 'flyctl', 'railway', 'heroku', 'supabase', 'semantic-release', 'aws', 'gcloud',
  'az', 'eas', 'np', 'release-it', 'lerna',
]);

/** Subcommands of project CLIs that change a database or publish: they ask. */
const BIN_RISKY: Record<string, RegExp> = {
  prisma: /^(migrate|db)$/,
  'drizzle-kit': /^(push|migrate|drop|up)$/,
  changeset: /^(publish|tag)$/,
  knex: /^(migrate:|seed:)/,
  sequelize: /^db:/,
};

/** A package spec that names a package from the registry the project already uses, or a local path. */
const PKG_NAME = /^(@[\w.-]+\/)?[\w.-]+(@[\w.^~<>=*|+ -]*)?$/;

/** Options that point a package manager at another registry, config, folder or the whole Mac. */
const PM_AWAY =
  /^(-g|--global|--location|--registry|--userconfig|--globalconfig|--prefix|--config|--cache|--store-dir|--virtual-store-dir|--modules-dir|--global-dir|--unsafe-perm|--script-shell|--node-options|--@[^=]+:registry|--\/\/|--_?auth|--token|--index-url|-i|--extra-index-url|--trusted-host|--user|--target|-t|--root|--break-system-packages|--system|--path|-C|--dir|--cwd|--manifest-path)(=|$)/;

const INSTALL_VERBS: Record<string, RegExp> = {
  npm: /^(install|i|in|isntall|add|ci|clean-install|uninstall|un|remove|rm|r|update|up|upgrade|dedupe|ddp|prune|rebuild|rb|audit)$/,
  pnpm: /^(install|i|add|remove|rm|uninstall|un|update|up|upgrade|dedupe|prune|rebuild|rb|fetch|import|audit)$/,
  yarn: /^(install|add|remove|upgrade|up|dedupe)$/,
  bun: /^(install|i|add|a|remove|rm|update)$/,
};

/** Options of package managers that take a value. */
const PM_VALUED = new Set(['--filter', '-F', '-w', '--workspace']);

/** An install from the project's package manager, with no other registry, config or global place. */
function installs(pm: string, words: Word[], cwds: Cwds, ctx: PolicyContext): boolean {
  const v = vals(words);
  if (v.some((w) => PM_AWAY.test(w))) return false;
  let verb: string | undefined;
  const specs: Word[] = [];
  for (let i = 0; i < words.length; i++) {
    const w = v[i]!;
    if (PM_VALUED.has(w)) {
      i++;
      continue;
    }
    if (w.startsWith('-')) continue;
    if (verb === undefined) verb = w;
    else specs.push(words[i]!);
  }
  if (verb === undefined) return pm === 'yarn' || pm === 'bun';
  if (!INSTALL_VERBS[pm]?.test(verb)) return false;
  return specs.every((s) => {
    const x = s.value ?? '';
    if (x.startsWith('workspace:')) return true;
    if (x.startsWith('.') || x.startsWith('/') || x.startsWith('file:'))
      return inSpace(literalWord(x.replace(/^file:/, '')), cwds, ctx);
    return PKG_NAME.test(x) && !x.includes(':');
  });
}

function pipInstalls(words: Word[], cwds: Cwds, ctx: PolicyContext): boolean {
  const v = vals(words);
  if (v.some((w) => PM_AWAY.test(w))) return false;
  const verb = v.find((w) => !w.startsWith('-'));
  if (verb === 'list' || verb === 'show' || verb === 'freeze' || verb === 'check') return true;
  if (verb !== 'install' && verb !== 'uninstall') return false;
  for (let i = v.indexOf(verb) + 1; i < v.length; i++) {
    const w = v[i]!;
    if (w === '-r' || w === '--requirement' || w === '-e' || w === '--editable' || w === '-c') {
      if (!words[i + 1] || !inSpace(words[i + 1]!, cwds, ctx)) return false;
      i++;
    } else if (w.startsWith('-')) continue;
    else if (w === '.' || w.startsWith('./')) {
      if (!inSpace(words[i]!, cwds, ctx)) return false;
    } else if (!/^[\w.-]+(\[[\w,.-]+\])?([<>=!~]=?[\w.*+!-]+(,[<>=!~]=?[\w.*+!-]+)*)?$/.test(w)) return false;
  }
  return true;
}

/** Subcommands that build, test, format or manage dependencies inside the project. */
const SUBS: Record<string, RegExp> = {
  cargo:
    /^(build|b|check|c|test|t|run|r|clippy|fmt|doc|d|bench|tree|metadata|add|remove|rm|update|fetch|clean|nextest|generate-lockfile|verify-project|locate-project)$/,
  go: /^(build|test|vet|run|fmt|generate|list|version|mod|work|get|tool|doc)$/,
  uv: /^(sync|lock|add|remove|run|venv|tree|export|pip)$/,
  poetry: /^(install|add|remove|lock|update|run|show|check|build|sync)$/,
  pipenv: /^(install|sync|run|lock|graph|check|update|uninstall)$/,
  bundle: /^(install|exec|update|add|check|list|outdated|lock)$/,
  swift: /^(build|test|run|package)$/,
  mvn: /^(test|compile|package|verify|clean|validate|dependency:tree)$/,
  dotnet: /^(build|test|run|restore|format|clean)$/,
  deno: /^(run|test|task|fmt|lint|check|bench|info|cache)$/,
  mix: /^(test|compile|format|deps\.get|deps\.compile)$/,
  rails: /^(test|routes|generate|g)$/,
};

/** Options that send a body or a file, or change where curl reads its options. */
const CURL_SENDS =
  /^(-d|--data.*|--json|-F|--form.*|-T|--upload-file|-K|--config|--unix-socket|--abstract-unix-socket|-x|--proxy|--proxy-.*|--netrc.*|-n|--libcurl|--trace.*|-D|--dump-header|-c|--cookie-jar|-b|--cookie)$/;
const CURL_VALUED = new Set([
  '-H',
  '--header',
  '-A',
  '--user-agent',
  '-e',
  '--referer',
  '-m',
  '--max-time',
  '--connect-timeout',
  '--retry',
  '--retry-delay',
  '--retry-max-time',
  '-w',
  '--write-out',
  '-o',
  '--output',
  '--url',
  '-X',
  '--request',
]);

/** curl or wget that only reads: GET or HEAD, output in the space. Any host. */
function webRead(name: string, words: Word[], cwds: Cwds, ctx: PolicyContext): boolean {
  const v = vals(words);
  if (name === 'wget') {
    for (let i = 0; i < v.length; i++) {
      const w = v[i]!;
      if (
        /^(--post-.*|--method|--body-.*|-i|--input-file|-e|--execute|--config|--load-cookies|--save-cookies|-x|--force-directories|-r|--recursive|-m|--mirror)(=|$)/.test(
          w,
        )
      )
        return false;
      if (w === '-O' || w === '-P') {
        const out = words[i + 1];
        if (!out || (out.value !== '-' && !inSpace(out, cwds, ctx))) return false;
        i++;
      }
    }
    return cwds.dirs.every((d) => inside(d, ctx.spaceRoot));
  }
  for (let i = 0; i < v.length; i++) {
    const raw = v[i]!;
    const flag = raw.startsWith('--') && raw.includes('=') ? raw.slice(0, raw.indexOf('=')) : raw;
    if (CURL_SENDS.test(flag)) return false;
    if (CURL_VALUED.has(flag)) {
      const value = flag === raw ? v[++i] : raw.slice(raw.indexOf('=') + 1);
      if (value === undefined) return false;
      if ((flag === '-X' || flag === '--request') && !/^(GET|HEAD)$/i.test(value)) return false;
      if ((flag === '-o' || flag === '--output') && value !== '-' && value !== '/dev/null') {
        if (!inSpace(literalWord(value), cwds, ctx)) return false;
      }
    } else if (/^(-O|--remote-name|--remote-name-all|-J|--remote-header-name)$/.test(flag)) {
      if (!cwds.dirs.every((d) => inside(d, ctx.spaceRoot))) return false;
    }
  }
  return true;
}

/** Docker commands that only read: listings, logs, inspections. */
const DOCKER_READ = /^(ps|images|logs|inspect|version|info|stats|top|port|diff|history|events|search)$/;
const DOCKER_OBJECT_READ = /^(ls|list|ps|inspect|logs|top|port|diff|stats|history|show|df|info)$/;
const COMPOSE_READ = /^(ps|logs|config|ls|images|top|version|port)$/;

export function dockerReads(words: Word[]): boolean {
  const v = vals(words);
  if (v.some((w) => /^(-H|--host|--context|-c|--config)(=|$)/.test(w))) return false;
  const ops = v.filter((w) => !w.startsWith('-'));
  const [a, b] = ops;
  if (!a) return true;
  if (DOCKER_READ.test(a)) return true;
  if (a === 'compose') {
    // Before the subcommand `-f` names a compose file, after it (`logs -f`) it follows output.
    const head = v.slice(0, v.indexOf(b ?? ''));
    return !!b && COMPOSE_READ.test(b) && !head.some((w) => /^(-f|--file|--project-directory)(=|$)/.test(w));
  }
  if (/^(container|image|network|volume|context|system|buildx|compose)$/.test(a))
    return !!b && DOCKER_OBJECT_READ.test(b);
  return false;
}

/** A database client pointed at this Mac: a local socket, localhost or a file in the space. */
function localDatabase(name: string, words: Word[], cwds: Cwds, ctx: PolicyContext): boolean {
  const v = vals(words);
  const LOCAL = /^(localhost|127\.0\.0\.1|::1|\[::1\]|0\.0\.0\.0)$/i;
  if (name === 'sqlite3') {
    const first = operands(words, ['-cmd', '-init', '-separator', '-newline', '-nullvalue']).ops[0];
    return !first || first.value === ':memory:' || inSpace(first, cwds, ctx);
  }
  for (let i = 0; i < v.length; i++) {
    const w = v[i]!;
    const host = /^(-h|--host)$/.test(w)
      ? v[i + 1]
      : /^--host=/.test(w)
        ? w.slice(7)
        : /^-h./.test(w) && name !== 'redis-cli'
          ? w.slice(2)
          : undefined;
    if (host !== undefined && !LOCAL.test(host) && !host.startsWith('/')) return false;
    const url = /^[a-z][\w+.-]*:\/\/(?:[^@/]*@)?(\[[^\]]+\]|[^:/?#]+)/i.exec(w);
    if (url && !LOCAL.test(url[1]!)) return false;
    if (
      /^(-f|--file|-o|--output|-L|--log-file)$/.test(w) &&
      (!words[i + 1] || !inSpace(words[i + 1]!, cwds, ctx))
    )
      return false;
  }
  return true;
}

/** A program from the project's own node_modules, by name, with what it's asked to do. */
function projectBin(bin: string | undefined, rest: Word[]): boolean {
  if (!bin || OUTWARD_BINS.has(bin)) return false;
  const sub = rest.find((w) => !(w.value ?? '').startsWith('-'))?.value ?? '';
  return !BIN_RISKY[bin]?.test(sub);
}

const installed = (ctx: PolicyContext, bin: string) =>
  existsSync(path.join(ctx.spaceRoot, 'node_modules', '.bin', bin));

/** Runs of the package managers beyond the project's scripts: installs, exec of installed bins. */
function packageManager(name: string, words: Word[], cwds: Cwds, ctx: PolicyContext): boolean {
  const v = vals(words);
  if (
    name === 'npx' ||
    name === 'bunx' ||
    (name === 'pnpm' && v[0] === 'dlx') ||
    (name === 'yarn' && v[0] === 'dlx')
  ) {
    if (name !== 'npx') return false;
    const rest = words.filter((w) => !/^(--no-install|--no|--offline|-q|--quiet)$/.test(w.value ?? ''));
    const offline = v.some((w) => w === '--no-install' || w === '--no' || w === '--offline');
    const bin = rest[0]?.value;
    if (!bin || bin.startsWith('-')) return false;
    return (offline || installed(ctx, bin)) && projectBin(bin, rest.slice(1));
  }
  const execAt = v.indexOf('exec');
  if (execAt >= 0 && (name === 'pnpm' || name === 'yarn')) {
    for (let i = 0; i < execAt; i++) {
      if (PM_VALUED.has(v[i]!)) i++;
      else if (!v[i]!.startsWith('-')) return false;
    }
    if (v.some((w) => PM_AWAY.test(w))) return false;
    const rest = words.slice(execAt + 1);
    return projectBin(rest[0]?.value, rest.slice(1));
  }
  return installs(name, words, cwds, ctx);
}

/** A script file run by an interpreter, or the file itself (`./scripts/x.sh`), in the space. */
function scriptInSpace(
  cmd: SimpleCommand,
  name: string | undefined,
  cwds: Cwds,
  ctx: PolicyContext,
): boolean {
  if (!name) return !!cmd.name && inSpace(literalWord(cmd.name), cwds, ctx);
  const v = vals(cmd.words);
  if (/^python/.test(name) && v[0] === '-m') {
    const mod = v[1] ?? '';
    if (mod === 'pip') return pipInstalls(cmd.words.slice(2), cwds, ctx);
    return PY_MODULES.has(mod);
  }
  if (v.some((w) => INLINE_CODE.test(w))) return false;
  if (name === 'deno' || name === 'bun') {
    const sub = v.find((w) => !w.startsWith('-'));
    if (name === 'bun' && sub === 'test') return true;
    if (name === 'deno' && sub && sub !== 'run' && !sub.includes('.') && !sub.includes('/'))
      return SUBS.deno!.test(sub);
  }
  const ops = operands(cmd.words, [
    '-r',
    '--require',
    '--import',
    '--loader',
    '--env-file',
    '-W',
    '-X',
  ]).ops.filter((w) => !['run', 'test'].includes(w.value ?? ''));
  const file = ops[0];
  return !!file && !/^https?:/.test(file.value ?? '') && inSpace(file, cwds, ctx);
}

/** git work on the space's own branch: new branches, rebases, merges, resets of unpushed commits. */
function gitWork(cmd: SimpleCommand, cwds: Cwds, ctx: PolicyContext): boolean {
  const { sub, rest, globals } = gitSubcommand(cmd.args);
  for (let i = 0; i < globals.length; i++) {
    const g = globals[i]!;
    if (g === '-C') {
      if (!cmd.words[i + 1] || !inSpace(cmd.words[i + 1]!, cwds, ctx)) return false;
      i++;
    } else if (!GIT_SAFE_GLOBALS.has(g ?? '')) return false;
  }
  if (!sub) return false;
  const w = rest as string[];
  const flags = w.filter((x) => x.startsWith('-'));
  const ops = w.filter((x) => !x.startsWith('-'));
  const has = (re: RegExp) => flags.some((f) => re.test(f));
  const pushed = () => ctx.branchPushed?.() ?? true;
  switch (sub) {
    case 'switch':
      return !has(/^(-f|--force|--discard-changes|-C|--force-create|--orphan)$/) && ops.length <= 2;
    case 'checkout': {
      if (
        has(/^(-f|--force|-B|-p|--patch|--ours|--theirs|--orphan|-m|--merge|--overlay)$/) ||
        w.includes('--')
      )
        return false;
      if (has(/^-b$/)) return ops.length <= 2;
      if (ops.length !== 1) return false;
      const target = ops[0]!;
      // `git checkout path` throws away that file's changes: only a branch name that isn't a path.
      return (
        target === '-' ||
        (/^[\w./-]+$/.test(target) &&
          target !== '.' &&
          !cwds.dirs.some((d) => existsSync(path.join(d, target))))
      );
    }
    case 'branch':
      return (
        !has(
          /^(-D|-f|--force|-u|--set-upstream-to.*|--unset-upstream|--edit-description|-M|-m|-C|-c|--move|--copy)$/,
        ) && ops.length <= 2
      );
    case 'tag':
      return !has(/^(-d|--delete|-f|--force)$/) && ops.length >= 1 && ops.length <= 2;
    case 'merge':
    case 'cherry-pick':
    case 'revert':
    case 'am':
    case 'apply':
    case 'bisect':
      return !has(/^(--no-verify)$/);
    case 'rebase':
      if (has(/^(-i|--interactive|-x|--exec|--root|--no-verify)(=|$)/)) return false;
      return !pushed();
    case 'pull':
      return (
        !has(/^(--no-verify|--force|-f|--upload-pack.*|--allow-unrelated-histories)$/) &&
        ops.every((o) => /^\+?[\w./-]+$/.test(o) && !o.includes('..'))
      );
    case 'reset':
      if (has(/^--hard$/)) return false;
      return !has(/^(-p|--patch)$/) && !pushed();
    case 'commit':
      return !has(/^(-n|--no-verify)$/);
    case 'stash': {
      const op = ops[0];
      return (
        op === 'push' ||
        op === 'save' ||
        op === 'branch' ||
        op === 'pop' ||
        op === 'apply' ||
        op === undefined
      );
    }
    case 'clean':
      return has(/^(-n|--dry-run)$/) && !has(/^-[a-zA-Z]*f/);
    default:
      return false;
  }
}

/** Whether Ask for risky runs a command the allowlist asked about. */
export function mediumAllows(cmd: SimpleCommand, cwds: Cwds, ctx: PolicyContext): boolean {
  if (cmd.unresolved || cmd.runs === 'stdin' || !known(cmd.words)) return false;
  if (cmd.assigns.some((a) => RISKY_VARS.test(a.split('=')[0]!))) return false;
  if (bigDelete(cmd, cwds, ctx)) return false;
  const name = programName(cmd);
  const base = name ? path.basename(name) : undefined;
  const writes = () => writesInPlaces(cmd, base, cwds, ctx).ok;
  if (!base || cmd.runs === 'file') return scriptInSpace(cmd, base, cwds, ctx) && writes();
  if (base === 'git') return gitWork(cmd, cwds, ctx);
  if (base === 'bun' && !INSTALL_VERBS.bun!.test(cmd.words[0]?.value ?? ''))
    return scriptInSpace(cmd, base, cwds, ctx) && writes();
  if (['npm', 'pnpm', 'yarn', 'bun', 'npx', 'bunx'].includes(base))
    return packageManager(base, cmd.words, cwds, ctx) && writes();
  if (base === 'pip' || base === 'pip3') return pipInstalls(cmd.words, cwds, ctx) && writes();
  if (base === 'uv' && cmd.words[0]?.value === 'pip')
    return pipInstalls(cmd.words.slice(1), cwds, ctx) && writes();
  if (SUBS[base] && base !== 'deno') {
    const v = vals(cmd.words);
    if (v.some((w) => PM_AWAY.test(w) || /^-modcache$|^-cache$/.test(w))) return false;
    const sub = v.find((w) => !w.startsWith('-'));
    return !!sub && SUBS[base]!.test(sub) && writes();
  }
  if (base === 'make' || base === 'gmake') {
    const v = vals(cmd.words);
    for (let i = 0; i < v.length; i++)
      if (/^(-C|-f|--file|--directory)$/.test(v[i]!)) {
        if (!cmd.words[i + 1] || !inSpace(cmd.words[i + 1]!, cwds, ctx)) return false;
        i++;
      }
    return writes();
  }
  if (SCRIPT_RUNNERS.test(base)) return scriptInSpace(cmd, base, cwds, ctx) && writes();
  if (TOOLS.has(base)) return writes();
  if (base === 'curl' || base === 'wget') return webRead(base, cmd.words, cwds, ctx) && writes();
  if (base === 'docker' || base === 'podman') return dockerReads(cmd.words);
  if (['sqlite3', 'psql', 'mysql', 'redis-cli', 'mongosh'].includes(base))
    return localDatabase(base, cmd.words, cwds, ctx) && writes();
  if (base === 'prisma' || base === 'drizzle-kit' || base === 'changeset')
    return projectBin(base, cmd.words) && writes();
  return false;
}

// --- Don't ask ------------------------------------------------------------------------------

/** Programs that act outside the sandbox or on your whole Mac: they ask at every level. */
// prettier-ignore
const LEAVES_SANDBOX = new Set([
  'sudo', 'doas', 'su', 'osascript', 'open', 'launchctl', 'kill', 'pkill', 'killall', 'ssh', 'scp',
  'sftp', 'rsync', 'shutdown', 'reboot', 'halt', 'diskutil', 'mount', 'umount', 'csrutil',
  'systemsetup', 'networksetup', 'scutil', 'pmset', 'tmutil', 'spctl', 'softwareupdate', 'mas',
]);

/** Why Don't ask still asks about a command, if it does. */
export function fullAsks(cmd: SimpleCommand): string | undefined {
  const name = programName(cmd);
  const base = name ? path.basename(name) : undefined;
  if (!base) return undefined;
  if (LEAVES_SANDBOX.has(base)) return `${base} acts outside the space’s sandbox.`;
  if ((base === 'docker' || base === 'podman' || base === 'nerdctl') && !dockerReads(cmd.words))
    return 'Containers run outside the space’s sandbox.';
  if (
    base === 'brew' &&
    /^(install|uninstall|reinstall|upgrade|tap|untap|services|link|unlink|remove|rm)$/.test(
      cmd.words.find((w) => !(w.value ?? '').startsWith('-'))?.value ?? '',
    )
  )
    return 'brew changes software for your whole Mac.';
  return undefined;
}

/** Whether the level runs a command the allowlist asked about. */
export function levelAllows(
  level: AutonomyLevel,
  cmd: SimpleCommand,
  cwds: Cwds,
  ctx: PolicyContext,
): boolean {
  if (level === 'full') return !fullAsks(cmd);
  if (level === 'medium') return !fullAsks(cmd) && mediumAllows(cmd, cwds, ctx);
  return false;
}
