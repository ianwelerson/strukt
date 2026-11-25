// Adding an MCP server to an agent Orca is about to start, from an `agent.launch.before` hook.
// More than one Strukt plugin may add one to the same launch (the Engine's space tools, the
// Dashboards builder), and Orca runs plugin hooks one after another in no order we control, so
// each addition merges with what's already on the command instead of adding a second flag.
//
// Claude Code: `--mcp-config` takes several files at once (space-separated), so a file is added
// to the existing flag. Codex: each server is its own `-c mcp_servers.<name>.…` setting.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export interface McpServerLaunch {
  command: string;
  args: string[];
  env: Record<string, string>;
}

const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
const MCP_FLAG = /--mcp-config((?:\s+'[^']*')+)/;

/** The agent's command with `server` added as `name`. Agents other than Claude and Codex are left as they are. */
export function addMcpServer(
  command: string,
  agent: string,
  name: string,
  server: McpServerLaunch,
  dir: string,
): string {
  if (agent === 'claude') {
    mkdirSync(dir, { recursive: true });
    const file = join(dir, `${name}.mcp.json`);
    writeFileSync(file, JSON.stringify({ mcpServers: { [name]: server } }, null, 2));
    if (command.includes(q(file))) return command;
    const m = command.match(MCP_FLAG);
    return m
      ? command.replace(MCP_FLAG, `--mcp-config${m[1]} ${q(file)}`)
      : `${command} --mcp-config ${q(file)}`;
  }
  if (agent === 'codex') {
    if (command.includes(`mcp_servers.${name}.`)) return command;
    const toml = (v: unknown) => JSON.stringify(v);
    const env = `{${Object.entries(server.env)
      .map(([k, v]) => `${k}=${toml(v)}`)
      .join(',')}}`;
    return [
      command,
      `-c ${q(`mcp_servers.${name}.command=${toml(server.command)}`)}`,
      `-c ${q(`mcp_servers.${name}.args=${toml(server.args)}`)}`,
      `-c ${q(`mcp_servers.${name}.env=${env}`)}`,
    ].join(' ');
  }
  return command;
}
