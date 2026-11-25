/**
 * Where a service's icon can be looked up before it is connected (Discover, a recommendation):
 * its website, else the address of its remote server, else the npm or PyPI package it runs.
 * The engine fetches only that address and caches the icon (`mcp.siteIcon`).
 */
import type { RegistryServer, ServerConfig } from '../work/mcpTypes';

/** Code hosts and package indexes: their icon is theirs, not the service's. */
const NOT_THE_SERVICE =
  /^(www\.)?(github\.com|gitlab\.com|bitbucket\.org|codeberg\.org|npmjs\.com|pypi\.org)$/;

const httpsSite = (url: string | null | undefined): string | null => {
  if (!url) return null;
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && !NOT_THE_SERVICE.test(u.hostname) ? `https://${u.hostname}` : null;
  } catch {
    return null;
  }
};

/** The site of one way to run it: its address, or its package on npm or PyPI. */
export function siteOfConfig(config: ServerConfig): string | null {
  if (config.transport !== 'stdio') return httpsSite(config.url);
  const program = config.command.split('/').pop() ?? config.command;
  const args = config.args.filter((a) => !a.startsWith('-'));
  const remote = config.args.map(httpsSite).find(Boolean);
  if (remote) return remote;
  const pkg = args[0];
  if (!pkg) return null;
  if (program === 'npx' || program === 'bunx') return `npm:${pkg.replace(/@[^@/]+$/, '')}`;
  if (program === 'uvx') return `pypi:${pkg.replace(/[=<>@].*$/, '')}`;
  return null;
}

export function siteOf(r: Pick<RegistryServer, 'website' | 'installs'>): string | null {
  return httpsSite(r.website) ?? r.installs.map((i) => siteOfConfig(i.config)).find(Boolean) ?? null;
}
