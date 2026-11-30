/**
 * The repo's own Strukt files, the ones Strukt for Mac and Strukt for Orca read too. A repo that
 * has never used Strukt gets them from the skill: the generated `.strukt/.gitignore` (so
 * `.strukt/local/` stays out of git before the skill writes anything there), and an entry in
 * `.strukt/mcp.json` for each server a spec reads, so the same dashboard reads its sources there
 * with each person's own sign-in. An entry is a URL and `oauth`, never a secret, and the skill
 * never changes an entry that is already there.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { looksLikeSecret, type DashboardSpec } from '@strukt/shared/dashboards/index';
import { MCP_SERVER_KEY, ProjectMcpFile, type ProjectMcpServer } from '@strukt/shared/projectFiles';
import { ensureStruktGitignore, writeStruktJson } from '@strukt/shared/struktFolder';

export const MCP_FILE = ['.strukt', 'mcp.json'] as const;
export const mcpFileOf = (root: string) => join(root, ...MCP_FILE);

/** The servers `.strukt/mcp.json` names, or why the file can't be read. */
export function readRepoServers(root: string): {
  servers: Record<string, ProjectMcpServer>;
  problem?: string;
} {
  const file = mcpFileOf(root);
  if (!existsSync(file)) return { servers: {} };
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return { servers: {}, problem: '.strukt/mcp.json isn’t valid JSON.' };
  }
  const parsed = ProjectMcpFile.safeParse(raw);
  if (!parsed.success)
    return {
      servers: {},
      problem: `.strukt/mcp.json isn’t a Strukt server file: ${parsed.error.issues[0]?.message ?? 'unknown shape'}.`,
    };
  return { servers: parsed.data.servers };
}

/** The spec's servers that `.strukt/mcp.json` doesn't name yet. */
export const missingFromRepo = (spec: DashboardSpec, servers: Record<string, unknown>) =>
  [...new Set(Object.values(spec.sources).map((s) => s.server))].filter((id) => !(id in servers)).sort();

/** Writes the generated `.strukt/.gitignore` when the repo has none. Yours is never replaced. */
export function ensureGitignore(root: string): 'written' | 'present' {
  const had = existsSync(join(root, '.strukt', '.gitignore'));
  ensureStruktGitignore(root);
  return had ? 'present' : 'written';
}

/** Why a server entry can't be added, or null when it can. */
export function serverProblem(id: string, url: string): string | null {
  if (!MCP_SERVER_KEY.test(id)) return `${id} isn’t a server id. Use lowercase letters, numbers and dashes.`;
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return `${url} isn’t a URL.`;
  }
  if (u.protocol !== 'https:') return 'The server’s URL starts with https://.';
  if (u.username || u.password || u.search || u.hash)
    return 'Give the server’s URL alone. Sign-in happens in Strukt, never in the URL.';
  if ([url, ...url.split(/[/?&=:#,;]+/)].some(looksLikeSecret))
    return 'That URL looks like it holds a secret. Give the server’s plain URL.';
  return null;
}

/**
 * Adds one server to `.strukt/mcp.json` as a URL each person signs in to (`oauth`). An entry that
 * is already there is kept as it is.
 */
export function addRepoServer(
  root: string,
  id: string,
  url: string,
  title?: string,
): { added: boolean; problem?: string } {
  const problem = serverProblem(id, url);
  if (problem) return { added: false, problem };
  const current = readRepoServers(root);
  if (current.problem) return { added: false, problem: current.problem };
  if (current.servers[id]) return { added: false };
  const entry: ProjectMcpServer = {
    ...(title?.trim() ? { title: title.trim().slice(0, 80) } : {}),
    url,
    transport: 'http',
    auth: 'oauth',
  };
  const file = ProjectMcpFile.parse({ version: 1, servers: { ...current.servers, [id]: entry } });
  writeStruktJson(root, 'mcp.json', file);
  return { added: true };
}
