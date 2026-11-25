/** GitHub's public API root. A GitHub Enterprise server sets its own (`STRUKT_GITHUB_API_URL`). */
export const GITHUB_API_URL = 'https://api.github.com';

/**
 * The web host of a GitHub API root, as remotes and the GitHub CLI name it:
 * `https://api.github.com` is `github.com`, `https://api.acme.ghe.com` is `acme.ghe.com`, and
 * `https://git.acme.dev/api/v3` is `git.acme.dev`. Anything that isn't a URL means github.com, and
 * so does a server on this Mac (a stand-in for GitHub in tests).
 */
export function githubHostOf(apiUrl: string | undefined): string {
  if (!apiUrl?.trim()) return 'github.com';
  let url: URL;
  try {
    url = new URL(apiUrl.trim());
  } catch {
    return 'github.com';
  }
  const host = url.host.toLowerCase();
  if (!host || /^(localhost|127\.\d+\.\d+\.\d+|\[::1\])(:\d+)?$/.test(host)) return 'github.com';
  return host.startsWith('api.') ? host.slice(4) : host;
}

/** A host name safe to put in a command line: letters, digits, dots, dashes and a port. */
export const isGithubHost = (host: string): boolean => /^[a-z0-9.-]{1,253}(:\d{1,5})?$/.test(host);
