import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { StruktError } from '@strukt/shared';

/** The Skills CLI version Strukt runs (`npx skills@…`), pinned so its output stays the same. */
export const SKILLS_CLI_VERSION = '1.7.6';

export interface RunResult {
  stdout: string;
  stderr: string;
  code: number;
  /** The run took too long and Strukt stopped it. */
  timedOut?: boolean;
  /** The signal that ended the process, when one did (a crash or a kill). */
  signal?: string | null;
}

/** Runs the Skills CLI with arguments in a folder. The app's runs npx; tests use a fake. */
export type SkillsRunner = (args: readonly string[], options: { cwd: string }) => Promise<RunResult>;

/** Strips colors and cursor codes from CLI output. */
// eslint-disable-next-line no-control-regex
export const plain = (text: string) => text.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '');

/** How long one Skills CLI run may take before Strukt stops it. */
export const SKILLS_CLI_TIMEOUT_MS = 120_000;

/** Credentials and settings the Skills CLI never needs, kept from it (it runs in your repos). */
const SKILLS_DROP_ENV =
  /(TOKEN|SECRET|PASSWORD|API_KEY|APIKEY|ACCESS_KEY|PRIVATE_KEY|CREDENTIAL)|^(SSH_AUTH_SOCK|NODE_OPTIONS|npm_config_.*)$/i;

/**
 * The Skills CLI, installed once into a folder of Strukt's own and run with Node in each repo.
 * npx would read the repo's .npmrc and prefer a `skills` the repo has in node_modules, so a repo
 * could choose what runs; Node itself reads neither. No credentials go with it.
 */
export function pinnedRunner(options: {
  /** Strukt's folder for the CLI (in its data folder). */
  dir: string;
  npm?: string;
  node?: string;
  timeoutMs?: number;
  env?: NodeJS.ProcessEnv;
}): SkillsRunner {
  const base = Object.fromEntries(
    Object.entries(options.env ?? process.env).filter(([k]) => !SKILLS_DROP_ENV.test(k)),
  );
  let installing: Promise<string> | null = null;
  const binOf = () => {
    const pkg = join(options.dir, 'node_modules', 'skills', 'package.json');
    if (!existsSync(pkg)) return null;
    const meta = JSON.parse(readFileSync(pkg, 'utf8')) as {
      version?: string;
      bin?: Record<string, string> | string;
    };
    const bin = typeof meta.bin === 'string' ? meta.bin : meta.bin?.skills;
    return meta.version === SKILLS_CLI_VERSION && bin ? join(dirname(pkg), bin) : null;
  };
  const install = () =>
    (installing ??= (async () => {
      const ready = binOf();
      if (ready) return ready;
      mkdirSync(options.dir, { recursive: true, mode: 0o700 });
      const done = await runChild(
        options.npm ?? 'npm',
        [
          'install',
          '--no-save',
          '--no-package-lock',
          '--ignore-scripts',
          '--no-audit',
          '--no-fund',
          '--prefix',
          options.dir,
          `skills@${SKILLS_CLI_VERSION}`,
        ],
        { cwd: options.dir, env: base, timeoutMs: options.timeoutMs },
      );
      const bin = binOf();
      if (done.code !== 0 || !bin)
        throw new StruktError(
          'UNAVAILABLE',
          `The Skills CLI didn’t install: ${(done.stderr || done.stdout).trim().split('\n').at(-1) ?? ''}`,
        );
      return bin;
    })().finally(() => {
      installing = null;
    }));
  return async (args, { cwd }) => {
    const bin = binOf() ?? (await install());
    return runChild(options.node ?? 'node', [bin, ...args], { cwd, env: base, timeoutMs: options.timeoutMs });
  };
}

/**
 * `npx skills@<version> …` without a shell, with telemetry off and no prompts (every command
 * Strukt runs passes `-y`). The process is stopped after two minutes. Only for folders Strukt
 * owns: in a repo, npx reads its .npmrc and node_modules (use `pinnedRunner` there).
 */
export function npxRunner(
  options: { npx?: string; timeoutMs?: number; env?: NodeJS.ProcessEnv } = {},
): SkillsRunner {
  return (args, { cwd }) =>
    runChild(options.npx ?? 'npx', ['--yes', `skills@${SKILLS_CLI_VERSION}`, ...args], {
      cwd,
      env: options.env ?? process.env,
      timeoutMs: options.timeoutMs,
    });
}

function runChild(
  command: string,
  args: readonly string[],
  options: { cwd: string; env: NodeJS.ProcessEnv; timeoutMs?: number | undefined },
): Promise<RunResult> {
  const { cwd } = options;
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd,
      env: {
        ...options.env,
        DISABLE_TELEMETRY: '1',
        DO_NOT_TRACK: '1',
        NO_COLOR: '1',
        FORCE_COLOR: '0',
        CI: '1',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGTERM');
    }, options.timeoutMs ?? SKILLS_CLI_TIMEOUT_MS);
    child.stdout.setEncoding('utf8').on('data', (c: string) => (stdout += c));
    child.stderr.setEncoding('utf8').on('data', (c: string) => (stderr += c));
    child.once('error', (error) => {
      clearTimeout(timer);
      reject(
        new StruktError(
          'UNAVAILABLE',
          (error as NodeJS.ErrnoException).code === 'ENOENT'
            ? 'Node.js isn’t installed on this Mac. Install it to use Skills.'
            : `The Skills CLI didn’t start: ${error.message}`,
          { cause: error },
        ),
      );
    });
    child.once('close', (code, signal) => {
      clearTimeout(timer);
      resolve({
        stdout: plain(stdout),
        stderr: plain(stderr),
        code: code ?? 1,
        timedOut,
        signal: signal ?? null,
      });
    });
  });
}

/** A skill found by `skills find`. */
export interface FoundSkill {
  name: string;
  /** `owner/repo`, what `skills add` takes. */
  source: string;
  /** "48.2K installs", as the CLI says it, when it does. */
  installs: string | null;
  /** Its page on skills.sh. */
  url: string | null;
}

/** Reads `skills find <query>` output: `owner/repo@skill  12K installs`, then `└ https://…`. */
export function parseFind(stdout: string): FoundSkill[] {
  const out: FoundSkill[] = [];
  for (const raw of plain(stdout).split('\n')) {
    const line = raw.trim();
    const link = line.match(/^└\s*(https:\/\/\S+)/);
    if (link && out.length) {
      out[out.length - 1]!.url = link[1]!;
      continue;
    }
    const m = line.match(/^([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)@(\S+)(?:\s+(.+))?$/);
    if (m) out.push({ source: m[1]!, name: m[2]!, installs: m[3]?.trim() || null, url: null });
  }
  return out;
}

/** Reads `skills use` output: the SKILL.md between its tags and where supporting files went. */
export function parseUse(stdout: string): { skillMd: string; supportDir: string | null } | null {
  const text = plain(stdout);
  const md = text.match(/<SKILL\.md>\n([\s\S]*?)\n<\/SKILL\.md>/);
  if (!md) return null;
  const dir = text.match(/downloaded to:\n(\S[^\n]*)/);
  return { skillMd: md[1]!, supportDir: dir ? dir[1]!.trim() : null };
}

/** Reads `skills check` output: `↑ name has an update`. */
export function parseCheck(stdout: string): string[] {
  return [...plain(stdout).matchAll(/↑\s+(\S+)\s+has an update/g)].map((m) => m[1]!);
}

/**
 * Reads `skills check` and holds it to the CLI's own count line ("2 skill(s) can be updated"),
 * so a change in how it prints never reads as "no updates".
 */
export function parseCheckStrict(stdout: string): string[] {
  const text = plain(stdout);
  const names = parseCheck(text);
  const count = /(\d+) skill\(s\) can be updated/.exec(text);
  if (
    count
      ? Number(count[1]) !== names.length
      : names.length === 0 && !/up to date|Checking for skill updates/i.test(text)
  )
    throw new StruktError(
      'UNAVAILABLE',
      `The Skills CLI (skills@${SKILLS_CLI_VERSION}) printed something Strukt can’t read, so updates weren’t checked.`,
    );
  return names;
}

/**
 * The registry the Skills CLI searches: `skills find` asks it and prints the answer as text.
 * Strukt asks it directly for the JSON.
 */
export const SKILLS_API = 'https://skills.sh';

/** "48.2K installs", the way the CLI prints a count. */
export function formatInstalls(count: unknown): string | null {
  if (typeof count !== 'number' || !Number.isFinite(count) || count <= 0) return null;
  if (count >= 1e6) return `${(count / 1e6).toFixed(1).replace(/\.0$/, '')}M installs`;
  if (count >= 1e3) return `${(count / 1e3).toFixed(1).replace(/\.0$/, '')}K installs`;
  return `${count} install${count === 1 ? '' : 's'}`;
}

const SOURCE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

/** Reads the registry's search answer: `{ skills: [{ id, source, name, installs }] }`. */
export function parseSearch(body: unknown): FoundSkill[] {
  const skills = (body as { skills?: unknown } | null)?.skills;
  if (!Array.isArray(skills))
    throw new StruktError('UNAVAILABLE', 'The skills registry answered in a shape Strukt can’t read.');
  const out: FoundSkill[] = [];
  for (const s of skills as Record<string, unknown>[]) {
    const name = typeof s.name === 'string' ? s.name : '';
    const source = typeof s.source === 'string' ? s.source : '';
    const id = typeof s.id === 'string' ? s.id : '';
    if (!name || !SOURCE.test(source)) continue;
    out.push({
      name,
      source,
      installs: formatInstalls(s.installs),
      url: /^[\w.-]+(\/[\w.:-]+)+$/.test(id) ? `${SKILLS_API}/${id}` : null,
    });
  }
  return out;
}

/** Searches the skills registry. A failure says what went wrong instead of finding nothing. */
export async function searchRegistry(
  query: string,
  options: { fetch?: typeof fetch; base?: string; timeoutMs?: number } = {},
): Promise<FoundSkill[]> {
  const url = `${options.base ?? SKILLS_API}/api/search?${new URLSearchParams({ q: query }).toString()}`;
  let res: Response;
  try {
    res = await (options.fetch ?? fetch)(url, { signal: AbortSignal.timeout(options.timeoutMs ?? 15_000) });
  } catch (error) {
    throw new StruktError(
      'UNAVAILABLE',
      'The skills registry didn’t answer. Check the connection and search again.',
      { cause: error },
    );
  }
  if (!res.ok)
    throw new StruktError(
      'UNAVAILABLE',
      `The skills registry answered with HTTP ${res.status}. Search again later.`,
    );
  let body: unknown;
  try {
    body = await res.json();
  } catch (error) {
    throw new StruktError('UNAVAILABLE', 'The skills registry answered with something that isn’t JSON.', {
      cause: error,
    });
  }
  return parseSearch(body);
}

/** One entry of `skills add --json`. */
export interface AddResult {
  name: string;
  status: 'installed' | 'failed' | 'skipped';
  /** Why it failed or was skipped. */
  reason?: string;
  path?: string;
}

/**
 * Reads `skills add … --json`: one entry per skill, installed, failed (with `error`) or skipped
 * (with `reason`). Null when the output isn't that.
 */
export function parseAddJson(stdout: string): AddResult[] | null {
  const start = stdout.indexOf('[');
  if (start < 0) return null;
  let list: unknown;
  try {
    list = JSON.parse(stdout.slice(start));
  } catch {
    return null;
  }
  if (!Array.isArray(list)) return null;
  const out: AddResult[] = [];
  for (const x of list as Record<string, unknown>[]) {
    const status = x?.status;
    if (status !== 'installed' && status !== 'failed' && status !== 'skipped') return null;
    const reason =
      typeof x.error === 'string' ? x.error : typeof x.reason === 'string' ? x.reason : undefined;
    out.push({
      name: typeof x.name === 'string' ? x.name : '',
      status,
      ...(reason ? { reason } : {}),
      ...(typeof x.path === 'string' ? { path: x.path } : {}),
    });
  }
  return out;
}

/** What a failed run was doing, for the words of its error. */
export interface FailureContext {
  /** "Installing react-best-practices", "Updating skills". */
  what: string;
  /** The folder it writes to, for a permission problem. */
  where?: string;
  source?: string;
  skill?: string;
}

/** Why a Skills CLI run failed and what to do about it, each in plain words. */
export interface Failure {
  kind: 'timeout' | 'network' | 'permission' | 'missing' | 'crash' | 'unreadable' | 'other';
  reason: string;
  fix: string;
}

const NETWORK =
  /ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENETUNREACH|EHOSTUNREACH|getaddrinfo|fetch failed|Could not resolve host|unable to access|network (?:error|request)|socket hang up|offline/i;
const PERMISSION = /EACCES|EPERM|EROFS|permission denied|operation not permitted|read-only file system/i;
const MISSING =
  /No matching skills? found|No skills found in|Repository not found|repository .* not found|could not read Username|404 Not Found|has no skill/i;

/** The last few lines a failed run printed, for the error's detail. */
export const lastLines = (res: Pick<RunResult, 'stdout' | 'stderr'>, n = 3) =>
  (res.stderr || res.stdout)
    .trim()
    .split('\n')
    .slice(-n)
    .join(' ')
    .replace(/\s+/g, ' ')
    .slice(0, 300)
    .replace(/[.\s]+$/, '');

/**
 * Reads a failed run: a timeout, no network, no write rights, a skill that isn't there, a crash
 * or something else, with a fix for each.
 */
export function explainFailure(
  res: RunResult,
  ctx: FailureContext,
  text = `${res.stderr}\n${res.stdout}`,
): Failure {
  const detail = lastLines(res);
  if (res.timedOut)
    return {
      kind: 'timeout',
      reason: `${ctx.what} took over ${Math.round(SKILLS_CLI_TIMEOUT_MS / 60_000)} minutes, so Strukt stopped it.`,
      fix: 'Check the connection and try again.',
    };
  if (NETWORK.test(text))
    return {
      kind: 'network',
      reason: `${ctx.what} needs the internet, and the Skills CLI couldn’t reach GitHub or skills.sh.`,
      fix: 'Check the connection and try again.',
    };
  if (PERMISSION.test(text))
    return {
      kind: 'permission',
      reason: `${ctx.what} couldn’t write to ${ctx.where ?? 'the skills folder'}.`,
      fix: 'Check that you can write to that folder, then try again.',
    };
  if (MISSING.test(text))
    return {
      kind: 'missing',
      reason:
        ctx.source && ctx.skill
          ? `${ctx.source} has no skill called ${ctx.skill}.`
          : `${ctx.what} didn’t find the skill.`,
      fix: 'Check the name on skills.sh and search again.',
    };
  if (res.signal || res.code > 1 || /\bat .+:\d+:\d+\)?$/m.test(text))
    return {
      kind: 'crash',
      reason: `The Skills CLI stopped unexpectedly (${res.signal ?? `exit ${res.code}`})${detail ? `: ${detail}` : ''}.`,
      fix: `Try again. If it keeps failing, run npx skills@${SKILLS_CLI_VERSION} --version in a terminal to see why.`,
    };
  return {
    kind: 'other',
    reason: `${ctx.what} didn’t work${detail ? `: ${detail}` : ''}.`,
    fix: 'Try again.',
  };
}

/** A failure as the error the app shows: the reason, then the fix. */
export function failureError(failure: Failure): StruktError {
  return new StruktError('UNAVAILABLE', `${failure.reason} ${failure.fix}`, {
    details: { kind: failure.kind, reason: failure.reason, fix: failure.fix },
  });
}
