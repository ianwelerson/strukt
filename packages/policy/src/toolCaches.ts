/**
 * Package-manager and build caches for sandboxed agents and checks. The sandbox keeps writes in
 * the space, so npm, pnpm, go, cargo, gradle and the rest can't write to their usual caches in
 * your home folder. Rather than opening those (they are shared with the builds you run
 * yourself, outside any sandbox), each tool is pointed at a folder Strukt owns, through the
 * environment variables the tools read. Your own caches stay as they are.
 *
 * Private registries: `~/.npmrc` stays unreadable (it holds tokens). A copy with only its
 * settings (registries, scopes, proxies, TLS options) and no credentials goes in the caches'
 * `config` folder, which agents can read but not change. See docs/security/tool-caches.md.
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export interface ToolCaches {
  /** The caches' root folder: writable for agents and checks. */
  root: string;
  /** Read-only for agents: the sanitized npmrc. */
  configDir: string;
  /** Environment for agents and checks: every tool's cache in `root`. */
  env: Record<string, string>;
  /**
   * True when `~/.npmrc` holds no credentials: the sandbox lets tools read it, so a tool that
   * ignores `npm_config_userconfig` (a task under turbo's strict env mode) reads it quietly.
   */
  npmrcReadable: boolean;
}

/** The folders, by tool, under the caches' root. */
export function toolCacheEnv(root: string): Record<string, string> {
  const at = (...p: string[]) => path.join(root, ...p);
  return {
    // npm (and npx)
    npm_config_cache: at('npm'),
    // pnpm: its store, metadata cache and state
    npm_config_store_dir: at('pnpm', 'store'),
    pnpm_config_store_dir: at('pnpm', 'store'),
    npm_config_cache_dir: at('pnpm', 'cache'),
    pnpm_config_cache_dir: at('pnpm', 'cache'),
    pnpm_config_state_dir: at('pnpm', 'state'),
    // yarn 1 and yarn 2+
    YARN_CACHE_FOLDER: at('yarn', 'cache'),
    YARN_GLOBAL_FOLDER: at('yarn', 'global'),
    // bun
    BUN_INSTALL_CACHE_DIR: at('bun'),
    // Go: build cache, module cache and `go install`'s folder
    GOCACHE: at('go', 'build'),
    GOMODCACHE: at('go', 'mod'),
    GOPATH: at('go', 'path'),
    // Rust: the registry and git caches (toolchains stay in ~/.rustup, read-only)
    CARGO_HOME: at('cargo'),
    // Gradle (and the wrapper's downloaded distributions)
    GRADLE_USER_HOME: at('gradle'),
    // Maven's local repository has no variable; MAVEN_OPTS sets it.
    MAVEN_OPTS: `-Dmaven.repo.local=${at('maven')}`,
    // Python
    PIP_CACHE_DIR: at('pip'),
    UV_CACHE_DIR: at('uv'),
    // CocoaPods
    CP_HOME_DIR: at('cocoapods'),
    // Corepack's downloaded package managers
    COREPACK_HOME: at('corepack'),
    // Tools that follow the XDG layout (and many Node tools) for anything else
    XDG_CACHE_HOME: at('xdg'),
  };
}

/** npmrc keys that are credentials, or files that hold them. */
const NPMRC_SECRET =
  /(^|:)(_auth|_authToken|_password|password|username|email|certfile|keyfile|cert|key|otp|token-?helper)$/i;

/**
 * An npmrc with only its settings: registries, scopes, proxies and TLS options stay; tokens,
 * passwords, usernames, client certificates and anything that names an environment variable
 * (`${NPM_TOKEN}`) are dropped. Comments and blank lines go too.
 */
export function sanitizeNpmrc(text: string): string {
  const out: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#') || line.startsWith(';')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    const value = line.slice(eq + 1).trim();
    if (NPMRC_SECRET.test(key)) continue;
    // Per-registry settings (`//host/:…`) are credentials in practice.
    if (key.startsWith('//')) continue;
    if (/\$\{[^}]*\}/.test(value)) continue;
    // A registry URL with a password in it.
    if (/^[a-z][a-z0-9+.-]*:\/\/[^/\s]*@/i.test(value)) continue;
    out.push(`${key}=${value}`);
  }
  return out.length ? `${out.join('\n')}\n` : '';
}

/** The lines of an npmrc that set something (no comments, no blank lines), trimmed. */
const settingLines = (text: string) =>
  text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#') && !l.startsWith(';'));

/** True when sanitizing would drop a line: the npmrc holds a credential, or something like one. */
export function npmrcHasCredentials(text: string): boolean {
  const kept = sanitizeNpmrc(text).split('\n').filter(Boolean);
  return settingLines(text).length !== kept.length;
}

/**
 * Turbo keeps its cache in the main checkout's `.turbo/cache` when run in a git worktree, which is
 * outside the space. Pointed at the space's own `.turbo/cache` (turbo's place outside worktrees),
 * unless the project's turbo.json sets `cacheDir` itself. Empty when the space has no turbo.json.
 */
export function turboCacheEnv(spaceRoot: string): Record<string, string> {
  try {
    const config = path.join(spaceRoot, 'turbo.json');
    if (!existsSync(config)) return {};
    if (/"cacheDir"\s*:/.test(readFileSync(config, 'utf8'))) return {};
    return { TURBO_CACHE_DIR: path.join(spaceRoot, '.turbo', 'cache') };
  } catch {
    return {};
  }
}

/**
 * Makes the caches' folders and writes the sanitized npmrc from `~/.npmrc` (rewritten each
 * call, so an old copy never outlives a change). Runs in the daemon, outside the sandbox.
 */
export function prepareToolCaches(root: string, home: string): ToolCaches {
  const env = toolCacheEnv(root);
  const configDir = path.join(root, 'config');
  mkdirSync(configDir, { recursive: true, mode: 0o700 });
  for (const [key, dir] of Object.entries(env))
    if (key !== 'MAVEN_OPTS') mkdirSync(dir, { recursive: true, mode: 0o700 });
  mkdirSync(path.join(root, 'maven'), { recursive: true, mode: 0o700 });
  const npmrc = path.join(configDir, 'npmrc');
  let text = '';
  let npmrcReadable = false;
  try {
    const source = path.join(home, '.npmrc');
    if (existsSync(source)) {
      const original = readFileSync(source, 'utf8');
      text = sanitizeNpmrc(original);
      npmrcReadable = !npmrcHasCredentials(original);
    }
  } catch {
    text = '';
  }
  const partial = `${npmrc}.partial`;
  writeFileSync(partial, text, { mode: 0o600 });
  renameSync(partial, npmrc);
  chmodSync(npmrc, 0o600);
  return { root, configDir, env: { ...env, npm_config_userconfig: npmrc }, npmrcReadable };
}
