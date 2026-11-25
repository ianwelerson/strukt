/**
 * Handing a session's endpoint to its agent (D23.2, D23.3), and the one call a provider makes to
 * serve its session's host tools.
 */
import { existsSync } from 'node:fs';
import path from 'node:path';
import type { SessionOptions } from '../agent';
import { serveHostTools, type HostEndpoint } from './endpoint';

/** How to start the stdio shim: Strukt's own Node and the shim's file. */
export interface ShimCommand {
  command: string;
  args: string[];
  /** Plain values the shim's process needs (Electron's binary runs as Node with these). */
  env: Record<string, string>;
}

/**
 * The bundled shim: `mcp-shim.mjs` beside the engine's bundle in the packaged app, else this
 * folder's `shim.ts`, which Node runs as is. `STRUKT_MCP_SHIM_ENTRY` overrides both.
 */
export function shimCommand(env: NodeJS.ProcessEnv = process.env): ShimCommand {
  const here = import.meta.dirname;
  const entry =
    env.STRUKT_MCP_SHIM_ENTRY?.trim() ||
    [path.join(here, 'mcp-shim.mjs'), path.join(here, 'shim.ts')].find((p) => existsSync(p)) ||
    path.join(here, 'shim.ts');
  return {
    command: process.execPath,
    args: [entry],
    // The packaged app without its engine helper runs Electron's binary as Node.
    env: process.versions.electron ? { ELECTRON_RUN_AS_NODE: '1' } : {},
  };
}

/** A stdio MCP server entry: what an agent's config takes. */
export interface StdioServerConfig {
  command: string;
  args: string[];
  env: Record<string, string>;
}

/**
 * What the agent's MCP config gets for Strukt's tools. Both hold the token: they go to the agent
 * over stdin or a pipe only, never in its arguments or a file, and are never logged.
 */
export interface HostEndpointHandover {
  /** Run the shim as a stdio server. */
  stdio: StdioServerConfig;
  /** Reach it over HTTP on localhost, for an agent that can't reach the socket. Null when off. */
  http: { url: string; headers: Record<string, string> } | null;
}

export function hostEndpointHandover(
  endpoint: HostEndpoint,
  shim: ShimCommand = shimCommand(),
): HostEndpointHandover {
  return {
    stdio: {
      command: shim.command,
      args: [...shim.args],
      env: {
        ...shim.env,
        STRUKT_MCP_SOCKET: endpoint.socketPath,
        STRUKT_MCP_TOKEN: endpoint.token,
        // The governor leaves MCP servers alone (ADR 0005).
        STRUKT_PROCESS: 'mcp',
      },
    },
    http: endpoint.url ? { url: endpoint.url, headers: { Authorization: `Bearer ${endpoint.token}` } } : null,
  };
}

export interface SessionHostTools {
  endpoint: HostEndpoint;
  handover: HostEndpointHandover;
  /** The server name the tools go under in the agent's config (`strukt`). */
  server: string;
  close(): Promise<void>;
}

/**
 * Serves a session's host tools for an agent that runs them over MCP: an endpoint checked by the
 * session's tool requirement, and the config to hand the agent. Null when the session has none. Close
 * it with the session.
 */
export async function serveSessionHostTools(
  options: Pick<SessionOptions, 'hostTools' | 'toolPermit'>,
  extra: { localhost?: boolean; root?: string; shim?: ShimCommand } = {},
): Promise<SessionHostTools | null> {
  const set = options.hostTools;
  if (!set?.tools.length) return null;
  const endpoint = await serveHostTools({
    tools: set,
    ...(options.toolPermit ? { requirement: options.toolPermit } : {}),
    ...(extra.localhost ? { localhost: true } : {}),
    ...(extra.root ? { root: extra.root } : {}),
  });
  return {
    endpoint,
    handover: hostEndpointHandover(endpoint, extra.shim),
    server: set.server,
    close: () => endpoint.close(),
  };
}
