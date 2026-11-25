import { execFile } from 'node:child_process';
import { accessSync, constants, readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const MARK = '__STRUKT_PATH__';
/** How long a login shell may take to start. Profiles that load nvm or conda can take seconds. */
export const SHELL_PATH_TIMEOUT_MS = 10_000;

type Env = Readonly<Record<string, string | undefined>>;

/** The newest Node nvm installed (`~/.nvm/versions/node/v22.11.0/bin`), when there is one. */
function nvmBin(nvmDir: string): string | null {
  try {
    const versions = readdirSync(join(nvmDir, 'versions', 'node'))
      .map((v) => ({ v, n: /^v(\d+)\.(\d+)\.(\d+)$/.exec(v)?.slice(1).map(Number) }))
      .filter((x): x is { v: string; n: number[] } => Boolean(x.n))
      .sort((a, b) => b.n[0]! - a.n[0]! || b.n[1]! - a.n[1]! || b.n[2]! - a.n[2]!);
    return versions[0] ? join(nvmDir, 'versions', 'node', versions[0].v, 'bin') : null;
  } catch {
    return null;
  }
}

/**
 * Folders tools usually live in on a Mac, kept even when the login shell can't be read:
 * Homebrew, ~/.local/bin, Volta, Bun, Cargo, and the shims of the usual Node managers (nvm's
 * current or newest Node, fnm's default, asdf's shims).
 */
export function commonToolDirs(home: string = homedir(), env: Env = {}): string[] {
  const nvmDir = env.NVM_DIR || join(home, '.nvm');
  const fnmDir = env.FNM_DIR || join(home, '.local', 'share', 'fnm');
  const asdfDir = env.ASDF_DATA_DIR || join(home, '.asdf');
  return [
    '/opt/homebrew/bin',
    '/opt/homebrew/sbin',
    '/usr/local/bin',
    join(home, '.local', 'bin'),
    join(home, '.volta', 'bin'),
    join(home, '.bun', 'bin'),
    join(home, '.cargo', 'bin'),
    ...(env.NVM_BIN ? [env.NVM_BIN] : []),
    ...[nvmBin(nvmDir)].filter((d): d is string => Boolean(d)),
    join(fnmDir, 'aliases', 'default', 'bin'),
    join(home, 'Library', 'Application Support', 'fnm', 'aliases', 'default', 'bin'),
    join(asdfDir, 'shims'),
  ];
}

/** Joins PATH lists in order, dropping empty and repeated entries. */
export function mergePaths(...lists: (string | undefined)[]): string {
  const seen = new Set<string>();
  for (const list of lists)
    for (const dir of (list ?? '').split(':')) if (dir && !seen.has(dir)) seen.add(dir);
  return [...seen].join(':');
}

/** Runs the login shell and resolves with what it printed. Tests pass a fake. */
export type ShellRunner = (shell: string, script: string, env: Env, timeoutMs: number) => Promise<string>;

const runShell: ShellRunner = (shell, script, env, timeoutMs) =>
  new Promise((resolve, reject) => {
    execFile(
      shell,
      ['-ilc', script],
      { timeout: timeoutMs, encoding: 'utf8', env: { ...env, TERM: 'dumb' }, maxBuffer: 4 * 1024 * 1024 },
      (error, stdout) => (error ? reject(error) : resolve(String(stdout))),
    );
  });

/**
 * The PATH your terminal gets: the login shell's own, between markers so a profile that prints
 * a banner or a motd doesn't spoil it. Null when the shell fails or takes longer than the
 * timeout. The one reader of the login shell's PATH: the app and the engine both use it.
 */
export async function readLoginShellPath(
  env: Env = process.env,
  options: { run?: ShellRunner; timeoutMs?: number } = {},
): Promise<string | null> {
  try {
    const out = await (options.run ?? runShell)(
      env.SHELL || '/bin/zsh',
      `printf '${MARK}%s${MARK}' "$PATH"`,
      env,
      options.timeoutMs ?? SHELL_PATH_TIMEOUT_MS,
    );
    const found = new RegExp(`${MARK}(.*?)${MARK}`, 's').exec(out)?.[1]?.trim();
    return found || null;
  } catch {
    // A slow or broken shell profile.
    return null;
  }
}

const ENV_MARK = '__STRUKT_ENV__';

/**
 * Every variable your login shell exports, as your terminal starts with them: PATH, the locale,
 * nvm's, asdf's and mise's variables, and whatever your profile sets. Read between markers, NUL
 * separated, so a banner or a value with newlines doesn't spoil it. Null when the shell fails or
 * takes longer than the timeout. It may hold secrets your profile exports: filter it before
 * passing it on (`agentShellEnv` in @strukt/policy).
 */
export async function readLoginShellEnv(
  env: Env = process.env,
  options: { run?: ShellRunner; timeoutMs?: number } = {},
): Promise<Record<string, string> | null> {
  try {
    const out = await (options.run ?? runShell)(
      env.SHELL || '/bin/zsh',
      `printf '${ENV_MARK}'; /usr/bin/env -0; printf '${ENV_MARK}'`,
      env,
      options.timeoutMs ?? SHELL_PATH_TIMEOUT_MS,
    );
    const start = out.indexOf(ENV_MARK);
    const end = out.lastIndexOf(ENV_MARK);
    if (start < 0 || end <= start) return null;
    const vars: Record<string, string> = {};
    for (const pair of out.slice(start + ENV_MARK.length, end).split('\0')) {
      const eq = pair.indexOf('=');
      if (eq <= 0) continue;
      const name = pair.slice(0, eq);
      if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) vars[name] = pair.slice(eq + 1);
    }
    return Object.keys(vars).length ? vars : null;
  } catch {
    return null;
  }
}

/**
 * The PATH tools should run with. An app opened from the Dock or Finder starts with only
 * `/usr/bin:/bin:/usr/sbin:/sbin`, so `gh`, `npx` and `claude` from Homebrew or nvm aren't found.
 * The login shell's PATH comes first, then the current one and the usual tool folders. Never throws.
 */
export async function loginShellPath(
  env: Env = process.env,
  options: { run?: ShellRunner; timeoutMs?: number } = {},
): Promise<string> {
  const fromShell = await readLoginShellPath(env, options);
  return mergePaths(fromShell ?? '', env.PATH, fallbackPath(env));
}

/** The usual tool folders as a PATH list: what is used before (or without) the login shell. */
export const fallbackPath = (env: Env = process.env): string =>
  commonToolDirs(env.HOME || homedir(), env).join(':');

/** Whether a file is there and may be run. */
const isProgram = (file: string): boolean => {
  try {
    if (!statSync(file).isFile()) return false;
    accessSync(file, constants.X_OK);
    return true;
  } catch {
    return false;
  }
};

/**
 * Where a program is on a PATH list (`uvx` → `/Users/me/.local/bin/uvx`), or null. A path with a
 * slash is checked as it is. Reads the disk every time, so a tool installed a moment ago is found.
 */
export function findCommand(command: string, pathList: string): string | null {
  if (!command) return null;
  if (command.includes('/')) return isProgram(command) ? command : null;
  for (const dir of pathList.split(':')) {
    if (!dir) continue;
    const file = join(dir, command);
    if (isProgram(file)) return file;
  }
  return null;
}

/** The PATH tools are looked for on now: the engine's own, then the usual folders, read again. */
export const currentToolPath = (env: Env = process.env): string => mergePaths(env.PATH, fallbackPath(env));

/** A program found on the PATH, and the PATH it runs with. */
export interface ResolvedCommand {
  /** Its full path, or null when it isn't on this Mac. */
  command: string | null;
  /** The PATH to give it, so the tools it runs in turn (`node` for `npx`) are found too. */
  path: string;
}

/**
 * Finds a server's program as it is now, never from a cache. First on the current PATH and the
 * usual folders (Homebrew, ~/.local/bin where the uv installer puts uvx, nvm, Volta…), read
 * again each time. When it isn't there, the login shell's PATH is read again too, since an
 * install can add a folder to it. Never throws.
 */
export async function resolveCommand(
  command: string,
  env: Env = process.env,
  options: { run?: ShellRunner; timeoutMs?: number } = {},
): Promise<ResolvedCommand> {
  const path = currentToolPath(env);
  const found = findCommand(command, path);
  if (found) return { command: found, path };
  const fromShell = await readLoginShellPath(env, options);
  const again = mergePaths(fromShell ?? '', path);
  return { command: findCommand(command, again), path: again };
}
