import { execFileSync } from 'node:child_process';

/** The real host name behind an SSH host alias (`Host gh-work` in ~/.ssh/config), or null. */
export type SshHostResolver = (alias: string) => string | null;

/** A host alias Strukt asks ssh about: a plain name, never something that reads as an option. */
const ALIAS = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,252}$/;

/** Reads `hostname` from `ssh -G <alias>` output. */
export function hostnameFromSshConfig(output: string): string | null {
  const m = /^hostname\s+(\S+)\s*$/im.exec(output);
  return m ? m[1]!.toLowerCase() : null;
}

/**
 * Resolves SSH host aliases with `ssh -G`, which prints the config ssh would use for a host
 * without connecting. Answers are cached for the process's life (a changed ~/.ssh/config is
 * read again after a restart). Any failure (no ssh, a timeout) counts as no alias.
 */
export function sshHostResolver(
  options: { run?: (alias: string) => string; timeoutMs?: number } = {},
): SshHostResolver {
  const cache = new Map<string, string | null>();
  const run =
    options.run ??
    ((alias: string) =>
      execFileSync('ssh', ['-G', alias], {
        encoding: 'utf8',
        timeout: options.timeoutMs ?? 3000,
        stdio: ['ignore', 'pipe', 'ignore'],
      }));
  return (alias) => {
    const key = alias.toLowerCase();
    if (cache.has(key)) return cache.get(key)!;
    let host: string | null = null;
    if (ALIAS.test(alias)) {
      try {
        host = hostnameFromSshConfig(run(alias));
      } catch {
        host = null;
      }
    }
    cache.set(key, host);
    return host;
  };
}

/** True for a remote git reaches over SSH: `ssh://…` or the scp form `host:owner/repo`. */
export function isSshRemote(remoteUrl: string): boolean {
  const url = remoteUrl.trim();
  if (/^ssh:\/\//i.test(url)) return true;
  return !/^[a-z+]+:\/\//i.test(url) && /^(?:[^@/\s]+@)?[^:/\s]+:(?!\/\/)/.test(url);
}
