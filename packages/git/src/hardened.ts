/**
 * Git with a hardened config, for what Strukt runs on the agent's behalf (pushes). A
 * repository's own config (`.git/config`, `config.worktree`, anything they include) can make
 * git run programs: hooks, fsmonitor, ssh commands, credential helpers, proxies. An agent may
 * have written it, so Strukt never runs those with its own authority:
 *
 * - hooks and `core.fsmonitor` off (as for every git Strukt runs, see run.ts);
 * - credential helpers reset, then only the user's own (global and system) ones re-added;
 * - refuse when the repository's config sets an ssh command, askpass, proxy, URL rewrite,
 *   extra HTTP headers or a remote program (`receivepack`, `uploadpack`, `vcs`);
 * - no inherited `GIT_*` environment.
 */
import { cleanGitEnv, git, GitError, type RunOptions } from './run';

/** Keys a repository's own config may not set when Strukt pushes. */
const REFUSED_LOCAL =
  /^(core\.(sshcommand|askpass|gitproxy)|url\..*\.(insteadof|pushinsteadof)|http\..*|https\..*|remote\..*\.(receivepack|uploadpack|vcs|proxy)|protocol\..*|ssh\.variant|credential\.(.*\.)?(helper|usehttppath|username))$/i;

const LOCAL_SCOPES = new Set(['local', 'worktree', 'command']);

export class UnsafeGitConfigError extends Error {
  constructor(readonly keys: string[]) {
    super(`The repository's git config sets ${keys.join(', ')}; Strukt won't push with it.`);
    this.name = 'UnsafeGitConfigError';
  }
}

interface ConfigEntry {
  scope: string;
  key: string;
  value: string;
}

async function configEntries(cwd: string, env: NodeJS.ProcessEnv): Promise<ConfigEntry[]> {
  let out: string;
  try {
    // NUL-separated so values with newlines can't forge entries.
    out = await git(['config', '--null', '--show-scope', '--list'], { cwd, env, replaceEnv: true });
  } catch (e) {
    if (e instanceof GitError && e.code === 1) return [];
    throw e;
  }
  const fields = out.split('\0');
  const entries: ConfigEntry[] = [];
  for (let i = 0; i + 1 < fields.length; i += 2) {
    const scope = fields[i]!;
    const [key, ...rest] = fields[i + 1]!.split('\n');
    entries.push({ scope, key: key!.toLowerCase(), value: rest.join('\n') });
  }
  return entries;
}

/**
 * The `-c` overrides that make a git run safe in this repository. Throws
 * UnsafeGitConfigError when its own config sets something Strukt won't neutralise silently.
 */
export async function hardenedConfig(cwd: string, env: NodeJS.ProcessEnv = cleanGitEnv()): Promise<string[]> {
  const entries = await configEntries(cwd, env);
  const refused = entries
    .filter((e) => LOCAL_SCOPES.has(e.scope) && REFUSED_LOCAL.test(e.key))
    .map((e) => e.key);
  if (refused.length) throw new UnsafeGitConfigError([...new Set(refused)]);
  const helpers = entries
    .filter((e) => !LOCAL_SCOPES.has(e.scope) && e.key === 'credential.helper')
    .map((e) => e.value);
  // Hooks and fsmonitor are off for every git Strukt runs (run.ts).
  return [
    // An empty value clears the helper list; then only the user's own come back.
    '-c',
    'credential.helper=',
    ...helpers.flatMap((h) => ['-c', `credential.helper=${h}`]),
  ];
}

/** Runs git in `cwd` with the hardened config and a clean environment. */
export async function hardenedGit(args: readonly string[], opts: RunOptions): Promise<string> {
  const env = { ...cleanGitEnv(opts.env ?? process.env) };
  const config = await hardenedConfig(opts.cwd, env);
  return git([...config, ...args], { ...opts, env, replaceEnv: true });
}
