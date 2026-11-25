import type { McpServerConfig } from '@anthropic-ai/claude-agent-sdk';
import type { McpServerSpec, SecretSource } from '@strukt/providers';

/** The marker that keeps the memory governor away from a process (ADR 0005). */
const MCP_MARKER = { STRUKT_PROCESS: 'mcp' } as const;

export interface ResolvedMcpServers {
  servers: Record<string, McpServerConfig>;
  /** Servers left out because a secret they need is missing from the Keychain. */
  missing: { server: string; secret: string }[];
}

/**
 * Turns Strukt's MCP servers into the Agent SDK's config, reading their secrets just before
 * the session starts. A server whose secret is gone is left out (the session still starts).
 * The result holds secrets: it goes to Claude Code through a pipe, never its arguments.
 */
export async function sdkMcpServers(
  specs: Readonly<Record<string, McpServerSpec>>,
  secrets: SecretSource,
): Promise<ResolvedMcpServers> {
  const servers: Record<string, McpServerConfig> = {};
  const missing: ResolvedMcpServers['missing'] = [];
  for (const [name, spec] of Object.entries(specs)) {
    if (spec.transport === 'stdio') {
      const env: Record<string, string> = { ...spec.env };
      let ok = true;
      for (const [variable, secret] of Object.entries(spec.secretEnv)) {
        const value = await secrets.get(secret);
        if (!value) {
          missing.push({ server: name, secret });
          ok = false;
          break;
        }
        env[variable] = value;
      }
      if (!ok) continue;
      servers[name] = {
        type: 'stdio',
        command: spec.command,
        args: [...spec.args],
        env: { ...env, ...MCP_MARKER },
      };
      continue;
    }
    const headers: Record<string, string> = { ...spec.headers };
    let ok = true;
    for (const [header, { secret, prefix }] of Object.entries(spec.secretHeaders)) {
      const value = await secrets.get(secret);
      if (!value) {
        missing.push({ server: name, secret });
        ok = false;
        break;
      }
      headers[header] = `${prefix ?? ''}${value}`;
    }
    if (!ok) continue;
    servers[name] = { type: spec.transport, url: spec.url, headers };
  }
  return { servers, missing };
}

/**
 * Where Claude Code reads Strukt's MCP servers from: a pipe on the process's fd 3. Their secrets
 * (header and env values) never appear in its arguments, which any process can read with `ps`,
 * and never touch the disk. Claude Code reads the pipe once at start; it is empty after that.
 */
export const MCP_CONFIG_FD = 3;

/** The arguments that point Claude Code at the piped config. They hold no secret. */
export const MCP_CONFIG_ARGS: readonly string[] = ['--mcp-config', `/dev/fd/${MCP_CONFIG_FD}`];

/** The piped config's text, in the shape `--mcp-config` takes. It holds secrets: never log it. */
export function mcpConfigText(servers: Readonly<Record<string, McpServerConfig>>): string {
  return JSON.stringify({ mcpServers: servers });
}
