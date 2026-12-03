/**
 * Your MCP servers through Strukt, for an agent that would otherwise call them with no approval
 * card (Codex, D25.5). Strukt connects to the server itself, lists its tools and serves them on a
 * session endpoint under the server's own name, so every call is `mcp__<server>__<tool>` to the
 * session's tool requirement, the same as Claude's MCP calls: the guard decides, and asks you
 * on an approval card when it should. A server's program runs under the session's Seatbelt
 * profile, as it would inside the agent's own process.
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import type { HostTool, HostToolSet, McpServerSpec } from '../agent';
import type { SecretSource } from '../secrets';

const SANDBOX_EXEC = '/usr/bin/sandbox-exec';
/** A tool may run long (a build, a query): the call waits while the server reports progress. */
const CALL_TIMEOUT_MS = 10 * 60_000;
/** Text kept from one result, so a huge answer can't flood the agent's context. */
const MAX_TEXT = 200_000;

export interface ProxyOptions {
  secrets: SecretSource;
  /** Where a server's program starts: the session's folder. */
  cwd?: string;
  /** The session's Seatbelt profile: a server's program runs under it. */
  profile?: string;
  /** PATH, HOME and the rest a program needs, already cleaned of the engine's secrets. */
  env?: Readonly<Record<string, string | undefined>>;
  /** Opens the connection (tests pass an in-memory one). Default: the spec's own transport. */
  transport?: (name: string, spec: McpServerSpec, env: Record<string, string>) => Transport;
}

export interface ProxiedServer {
  /** The server's tools as host tools, under its own name. */
  set: HostToolSet;
  close(): Promise<void>;
}

const defined = (env: Readonly<Record<string, string | undefined>>) =>
  Object.fromEntries(Object.entries(env).filter((e): e is [string, string] => typeof e[1] === 'string'));

/** How a server is reached: the program to start (under the profile), or the address. Secrets read now. */
export async function launchOf(
  spec: McpServerSpec,
  o: ProxyOptions,
): Promise<
  { make: () => Transport } | { stdio: { command: string; args: string[]; env: Record<string, string> } }
> {
  if (spec.transport === 'stdio') {
    const env: Record<string, string> = { ...defined(o.env ?? {}), ...spec.env, STRUKT_PROCESS: 'mcp' };
    for (const [k, secret] of Object.entries(spec.secretEnv)) {
      const value = await o.secrets.get(secret);
      if (value) env[k] = value;
    }
    const [command, args] =
      o.profile === undefined
        ? [spec.command, [...spec.args]]
        : [SANDBOX_EXEC, ['-p', o.profile, spec.command, ...spec.args]];
    return { stdio: { command, args, env } };
  }
  const headers: Record<string, string> = { ...spec.headers };
  for (const [h, s] of Object.entries(spec.secretHeaders)) {
    const value = await o.secrets.get(s.secret);
    if (value) headers[h] = `${s.prefix ?? ''}${value}`;
  }
  const url = new URL(spec.url);
  const requestInit = { headers };
  return {
    make: () =>
      spec.transport === 'http'
        ? new StreamableHTTPClientTransport(url, { requestInit })
        : new SSEClientTransport(url, { requestInit }),
  };
}

/** A result's content as the text the agent reads. */
function textOf(content: unknown): string {
  if (!Array.isArray(content)) return '';
  const parts = content.map(
    (c: { type?: string; text?: string; resource?: { uri?: string; text?: string } }) => {
      if (c.type === 'text' && typeof c.text === 'string') return c.text;
      if (c.type === 'resource' && c.resource)
        return typeof c.resource.text === 'string' ? c.resource.text : `[resource ${c.resource.uri ?? ''}]`;
      return `[${c.type ?? 'content'}]`;
    },
  );
  const text = parts.join('\n');
  return text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}\n[cut at ${MAX_TEXT} characters]` : text;
}

/** A tool name the endpoint accepts: letters, digits, `_` and `-` only. */
const SAFE_NAME = /^[A-Za-z0-9_-]{1,128}$/;

/**
 * Connects to one of your MCP servers and returns its tools as host tools. Throws when the server
 * can't be reached, with its own words. Close it with the session.
 */
export async function proxyMcpServer(
  name: string,
  spec: McpServerSpec,
  o: ProxyOptions,
): Promise<ProxiedServer> {
  const opened = await launchOf(spec, o);
  let transport: Transport;
  if ('stdio' in opened) {
    const s = opened.stdio;
    transport = o.transport
      ? o.transport(name, spec, s.env)
      : new StdioClientTransport({
          command: s.command,
          args: s.args,
          env: s.env,
          stderr: 'ignore',
          ...(o.cwd ? { cwd: o.cwd } : {}),
        });
  } else {
    transport = o.transport ? o.transport(name, spec, {}) : opened.make();
  }
  const client = new Client({ name: 'strukt', version: '0.0.0' });
  try {
    await client.connect(transport);
  } catch (error) {
    await client.close().catch(() => undefined);
    throw new Error(`${name} didn’t start: ${error instanceof Error ? error.message : String(error)}`, {
      cause: error,
    });
  }
  let listed;
  try {
    listed = await client.listTools();
  } catch (error) {
    await client.close().catch(() => undefined);
    throw new Error(
      `${name} didn’t list its tools: ${error instanceof Error ? error.message : String(error)}`,
      {
        cause: error,
      },
    );
  }
  const tools: HostTool[] = listed.tools
    .filter((t) => SAFE_NAME.test(t.name))
    .map((t) => ({
      name: t.name,
      description: t.description ?? '',
      // JSON Schema as the server gave it: the endpoint lists it as is.
      input: t.inputSchema,
      readOnly: t.annotations?.readOnlyHint === true,
      async run(args) {
        const result = await client.callTool({ name: t.name, arguments: args }, undefined, {
          timeout: CALL_TIMEOUT_MS,
          resetTimeoutOnProgress: true,
        });
        const text =
          'content' in result
            ? textOf(result.content)
            : JSON.stringify((result as { toolResult?: unknown }).toolResult ?? null);
        return { text, ...(result.isError === true ? { isError: true } : {}) };
      },
    }));
  return {
    set: { server: name, tools },
    close: () => client.close().catch(() => undefined),
  };
}
