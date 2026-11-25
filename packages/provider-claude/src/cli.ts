import { execFile } from 'node:child_process';
import { accessSync, constants, realpathSync, statSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { StruktError } from '@strukt/shared';

/**
 * The Claude CLI you are signed in to. Strukt only runs it: `claude --version` to check it speaks
 * the Agent SDK's protocol, and `claude -p` for short completions. Whether it is signed in comes
 * from setup's one reader of `claude auth status` (core's `claudeCli`). It never reads the CLI's
 * credentials; the CLI keeps them in your Keychain.
 */

type Env = Readonly<Record<string, string | undefined>>;

/**
 * Runs a program with arguments (no shell); resolves with stdout. `env` replaces the
 * environment when given. A failure carries the program's stderr as its message, so a flag the
 * CLI doesn't take can be told apart from a sign-in problem. Tests pass a fake.
 */
export type RunCli = (file: string, args: readonly string[], timeoutMs: number, env?: Env) => Promise<string>;

/** An environment without an API key, which would make the CLI bill it instead of your plan. */
export function cliEnv(base: Env = process.env): Record<string, string | undefined> {
  const env = { ...base };
  delete env.ANTHROPIC_API_KEY;
  delete env.ANTHROPIC_AUTH_TOKEN;
  return env;
}

const run: RunCli = (file, args, timeoutMs, env) =>
  new Promise((resolve, reject) => {
    execFile(
      file,
      args,
      { timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024, env: env ?? cliEnv() },
      (err, stdout, stderr) => {
        if (!err) return resolve(String(stdout));
        const said = String(stderr ?? '').trim();
        // The CLI can print its JSON result and still exit non-zero: keep stdout for the parser.
        reject(Object.assign(said ? new Error(said, { cause: err }) : err, { stdout: String(stdout ?? '') }));
      },
    );
  });

/** Where `claude` is on a PATH, or null. */
export function findClaude(pathEnv: string = process.env.PATH ?? ''): string | null {
  for (const dir of pathEnv.split(delimiter).filter(Boolean)) {
    const file = join(dir, 'claude');
    try {
      accessSync(file, constants.X_OK);
      return file;
    } catch {
      // not here
    }
  }
  return null;
}

/** "Claude Pro" for `pro`, "Claude Max" for `max`. */
export const planName = (plan: string | null): string =>
  plan ? `Claude ${plan.charAt(0).toUpperCase()}${plan.slice(1)}` : 'your Claude plan';

/**
 * The JSON object a CLI printed: the whole output, or else its last line that is one. A CLI
 * can print a notice (an update, a warning) before or after its answer. Null when none parses.
 */
export function lastJsonObject(out: string): Record<string, unknown> | null {
  const asObject = (text: string): Record<string, unknown> | null => {
    try {
      const value: unknown = JSON.parse(text);
      return value && typeof value === 'object' && !Array.isArray(value)
        ? (value as Record<string, unknown>)
        : null;
    } catch {
      return null;
    }
  };
  const whole = asObject(out.trim());
  if (whole) return whole;
  const lines = out.split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]!.trim();
    if (!line.startsWith('{')) continue;
    const found = asObject(line);
    if (found) return found;
  }
  return null;
}

// ── Version ────────────────────────────────────────────────────────────────────────────────

/** `2.1.318` from `2.1.318 (Claude Code)`, or null. */
export function parseCliVersion(text: string): string | null {
  return /(\d+)\.(\d+)\.(\d+)/.exec(text)?.[0] ?? null;
}

/** Compares two `x.y.z` versions: negative when `a` is older. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d) return d;
  }
  return 0;
}

const versions = new Map<string, { stamp: string; version: string | null }>();

/** What identifies one build of the CLI on disk: its real path (updates swap it) and change time. */
function stampOf(executable: string): string | null {
  try {
    const real = realpathSync(executable);
    const st = statSync(real);
    return `${real}:${st.mtimeMs}:${st.size}`;
  } catch {
    return null;
  }
}

/**
 * Your `claude`'s version, from `claude --version`. Read once per build of the CLI on disk, so
 * an update counts from the next session. Null when it can't be read. Never throws.
 */
export async function claudeCliVersion(executable: string, runCli: RunCli = run): Promise<string | null> {
  const stamp = runCli === run ? stampOf(executable) : null;
  const known = versions.get(executable);
  if (stamp && known?.stamp === stamp) return known.version;
  let version: string | null;
  try {
    version = parseCliVersion(await runCli(executable, ['--version'], 10_000));
  } catch {
    version = null;
  }
  if (stamp) versions.set(executable, { stamp, version });
  return version;
}

/** What an agent error is about, so the app can offer the fix that matches. */
export const CLI_VERSION_ERROR = 'cli_version';

const OWN_COPY = 'or Connect Claude so Strukt runs its own copy of Claude Code';

/**
 * Why your CLI's `version` can't drive this Agent SDK, or null when it can. The SDK speaks
 * the protocol of the Claude Code it ships with (`needed`): your CLI must be that version or a
 * later one of the same major version.
 */
export function cliVersionProblem(version: string, needed: string): string | null {
  const major = (v: string) => Number(v.split('.')[0]);
  if (major(version) > major(needed))
    return `Your Claude CLI is version ${version}, which this Strukt doesn't support yet. Update Strukt, ${OWN_COPY}.`;
  if (compareVersions(version, needed) < 0)
    return `Your Claude CLI is version ${version}. Strukt needs ${needed} or later. Run claude update in Terminal, ${OWN_COPY}.`;
  return null;
}

/**
 * Checks your `claude` before Strukt drives it. Throws a plain error with the fix when its
 * version is outside what the SDK speaks. An unreadable version doesn't block: the session
 * reports its own error then.
 */
export async function checkClaudeCli(
  executable: string,
  needed: string | null,
  runCli: RunCli = run,
): Promise<{ version: string | null }> {
  if (!needed) return { version: null };
  const version = await claudeCliVersion(executable, runCli);
  const problem = version ? cliVersionProblem(version, needed) : null;
  if (problem)
    throw new StruktError('UNAVAILABLE', problem, {
      details: { agentError: CLI_VERSION_ERROR, version, needed },
    });
  return { version };
}

// ── Completions ────────────────────────────────────────────────────────────────────────────

export interface CliCompletion {
  text: string;
  structured?: unknown;
  usage: { input: number; output: number; cacheRead: number; cacheWrite: number };
  costUsd: number;
}

export interface CliCompleteOptions {
  run?: RunCli;
  /** The environment the CLI runs with. Default: the daemon's, without an API key. */
  env?: Env;
}

/** The flag a CLI said it doesn't know, from commander's `error: unknown option '--x'`. */
const unknownFlag = (text: string) => /unknown option '([^']+)'/i.exec(text)?.[1] ?? null;

/**
 * One short completion through the CLI: no tools, no settings, no MCP servers, no session kept.
 * Used for the small model when Claude is reached through a CLI. Check an outside CLI's
 * version first (`checkClaudeCli`): these flags need a recent one.
 */
export async function cliComplete(
  executable: string,
  request: { system: string; prompt: string; model: string; schema?: Record<string, unknown> },
  options: CliCompleteOptions = {},
): Promise<CliCompletion> {
  const args = [
    '-p',
    '--model',
    request.model,
    '--system-prompt',
    request.system,
    '--tools',
    '',
    '--no-session-persistence',
    '--setting-sources',
    '',
    '--strict-mcp-config',
    '--disable-slash-commands',
    '--output-format',
    'json',
    ...(request.schema ? ['--json-schema', JSON.stringify(request.schema)] : []),
    '--',
    request.prompt,
  ];
  let out: string;
  try {
    out = await (options.run ?? run)(executable, args, 120_000, options.env);
  } catch (error) {
    const said = error instanceof Error ? error.message : String(error);
    const flag = unknownFlag(said);
    if (flag)
      throw new StruktError(
        'UNAVAILABLE',
        `Your Claude CLI doesn't take ${flag}. Run claude update in Terminal, then try again.`,
        { cause: error, details: { agentError: CLI_VERSION_ERROR } },
      );
    // Killed by the timeout: say so, not "signed in?".
    const { killed, signal, code } = error as { killed?: boolean; signal?: string | null; code?: unknown };
    if (killed || signal === 'SIGTERM' || code === 'ETIMEDOUT')
      throw new StruktError(
        'UNAVAILABLE',
        'The Claude CLI didn’t finish in 2 minutes, so Strukt stopped it. Try again, or run claude in Terminal to see why.',
        { cause: error },
      );
    if (code === 'ENOENT')
      throw new StruktError(
        'UNAVAILABLE',
        'The Claude CLI isn’t there any more. Install Claude Code again, or pick an API key in Settings › AI.',
        { cause: error },
      );
    // An error result still comes back as JSON on stdout: read it for the CLI's own words.
    const printed = (error as { stdout?: unknown }).stdout;
    if (typeof printed !== 'string' || !lastJsonObject(printed))
      throw new StruktError('UNAVAILABLE', 'The Claude CLI didn’t answer. Check that it is signed in.', {
        cause: error,
      });
    out = printed;
  }
  const r = lastJsonObject(out) as {
    is_error?: boolean;
    result?: unknown;
    structured_output?: unknown;
    total_cost_usd?: number;
    usage?: {
      input_tokens?: number;
      output_tokens?: number;
      cache_read_input_tokens?: number;
      cache_creation_input_tokens?: number;
    };
  } | null;
  if (!r) throw new StruktError('UNAVAILABLE', 'The Claude CLI answered with something Strukt can’t read.');
  const said = typeof r.result === 'string' ? r.result : '';
  if (r.is_error) throw new StruktError('UNAVAILABLE', said || 'The Claude CLI returned an error.');
  const u = r.usage ?? {};
  return {
    text: said.trim(),
    ...(r.structured_output !== undefined ? { structured: r.structured_output } : {}),
    usage: {
      input: u.input_tokens ?? 0,
      output: u.output_tokens ?? 0,
      cacheRead: u.cache_read_input_tokens ?? 0,
      cacheWrite: u.cache_creation_input_tokens ?? 0,
    },
    costUsd: typeof r.total_cost_usd === 'number' ? r.total_cost_usd : 0,
  };
}
