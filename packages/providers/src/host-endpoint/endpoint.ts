/**
 * The per-session MCP endpoint (D23.1, D23.2). Claude runs Strukt's host tools in process; other
 * agents reach the same tools here: an MCP server over HTTP on a unix socket in the session's
 * own folder (and on localhost only for an agent that can't reach a socket), behind a bearer
 * token made for the session.
 *
 * The token lives only in this process's memory. It reaches the agent in its MCP config over
 * stdin or a pipe, never on a command line or in a file. A request without it, or with another
 * session's, gets a 401 and `onRejected`. Each tool call passes the session's tool requirement first,
 * the way Claude's PreToolUse hook checks its in-process host tools.
 */
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  type CallToolResult,
} from '@modelcontextprotocol/sdk/types.js';
import { MAX_SOCKET_PATH } from '@strukt/shared';
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import {
  createServer,
  type IncomingMessage,
  type Server as HttpServer,
  type ServerResponse,
} from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import type { HostTool, HostToolSet, ToolPermit } from '../agent';

/** The path the endpoint answers on. */
export const HOST_ENDPOINT_PATH = '/mcp';

export interface HostEndpointOptions {
  tools: HostToolSet;
  /** The session's tool requirement: every call is checked (and may ask you) before it runs. */
  requirement?: ToolPermit;
  /** Where session folders go. Default `<temp>/strukt-sessions`, which the agent sandbox can reach. */
  root?: string;
  /** Also listen on 127.0.0.1, for an agent that can't reach a unix socket. Default off. */
  localhost?: boolean;
}

export interface HostEndpoint {
  /** The session's folder (mode 0700), removed on close. */
  readonly dir: string;
  /** The unix socket (mode 0600) in it. */
  readonly socketPath: string;
  /** `http://127.0.0.1:<port>/mcp` when localhost is on, else null. */
  readonly url: string | null;
  /** The bearer token. Hand it over a pipe or stdin only; never log it. */
  readonly token: string;
  readonly closed: boolean;
  /** Stops listening, ends calls in flight and removes the folder. */
  close(): Promise<void>;
}

/** The name the requirement sees a host tool by, the same as Claude's: `mcp__<server>__<tool>`. */
export const endpointToolName = (server: string, name: string) => `mcp__${server}__${name}`;

/** The tool's arguments as JSON Schema, for `tools/list`. */
function inputSchemaOf(tool: HostTool): { type: 'object'; [k: string]: unknown } {
  if (tool.input instanceof z.ZodType) {
    try {
      const schema = z.toJSONSchema(tool.input, { io: 'input', unrepresentable: 'any' }) as Record<
        string,
        unknown
      >;
      delete schema.$schema;
      if (schema.type === 'object') return schema as { type: 'object' };
    } catch {
      // A schema JSON Schema can't express: the tool checks its arguments itself.
    }
  }
  // JSON Schema already (a proxied server's tool, proxy.ts): listed as the server gave it.
  if (
    typeof tool.input === 'object' &&
    tool.input !== null &&
    (tool.input as { type?: unknown }).type === 'object'
  )
    return tool.input as { type: 'object' };
  return { type: 'object', additionalProperties: true };
}

const errorResult = (text: string): CallToolResult => ({ content: [{ type: 'text', text }], isError: true });

/**
 * Runs one host tool the way Claude's in-process server does, after the session's requirement: a `deny`
 * refuses, an `ask` waits for your answer on an approval card.
 */
export async function callHostTool(
  set: HostToolSet,
  requirement: ToolPermit | undefined,
  name: string,
  args: Record<string, unknown>,
  signal: AbortSignal,
): Promise<CallToolResult> {
  const tool = set.tools.find((t) => t.name === name);
  if (!tool) return errorResult(`There is no Strukt tool called ${name}.`);
  if (requirement) {
    const call = { tool: endpointToolName(set.server, name), input: args, id: `host-${randomUUID()}` };
    let verdict;
    try {
      verdict = requirement.check(call);
    } catch {
      return errorResult('Strukt could not check this tool call.');
    }
    if (verdict.decision === 'deny') return errorResult(verdict.reason);
    if (verdict.decision === 'ask') {
      const answer = await requirement.approve(call, verdict.reason, signal);
      if (!answer.allow)
        return errorResult(answer.message ?? 'You didn’t allow this. Find another way or ask.');
    }
  }
  try {
    const out = await tool.run(args);
    return { content: [{ type: 'text', text: out.text }], ...(out.isError ? { isError: true } : {}) };
  } catch (error) {
    return errorResult(error instanceof Error ? error.message : String(error));
  }
}

/** One MCP server for one request (stateless): lists the session's tools and runs them. */
function mcpServer(set: HostToolSet, requirement: ToolPermit | undefined): Server {
  const server = new Server({ name: set.server, version: '1.0.0' }, { capabilities: { tools: {} } });
  server.setRequestHandler(ListToolsRequestSchema, () => ({
    tools: set.tools.map((t) => ({
      name: t.name,
      description: t.description,
      inputSchema: inputSchemaOf(t),
      annotations: { readOnlyHint: t.readOnly },
    })),
  }));
  server.setRequestHandler(CallToolRequestSchema, (req, extra) =>
    callHostTool(
      set,
      requirement,
      req.params.name,
      (req.params.arguments ?? {}) as Record<string, unknown>,
      extra.signal,
    ),
  );
  return server;
}

const digest = (s: string) => createHash('sha256').update(s).digest();

/** Starts a session's endpoint. Close it with the session. */
export async function serveHostTools(options: HostEndpointOptions): Promise<HostEndpoint> {
  const root = options.root ?? path.join(tmpdir(), 'strukt-sessions');
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const dir = mkdtempSync(path.join(root, 's-'));
  chmodSync(dir, 0o700);
  const socketPath = path.join(dir, 'mcp.sock');
  if (Buffer.byteLength(socketPath) > MAX_SOCKET_PATH) {
    rmSync(dir, { recursive: true, force: true });
    throw new Error(`The session's socket path is too long for macOS: ${socketPath}`);
  }
  const token = randomBytes(32).toString('base64url');
  const expected = digest(token);
  const open = new Set<{ close(): Promise<void> }>();
  let closed = false;

  const reply = (res: ServerResponse, status: number, body: object, headers: Record<string, string> = {}) => {
    res.writeHead(status, { 'content-type': 'application/json', ...headers });
    res.end(JSON.stringify(body));
  };

  async function handle(req: IncomingMessage, res: ServerResponse) {
    if (closed) return reply(res, 503, { error: 'This session has ended.' });
    if (new URL(req.url ?? '/', 'http://endpoint').pathname !== HOST_ENDPOINT_PATH)
      return reply(res, 404, { error: 'Not found.' });
    const given = /^Bearer\s+(\S+)$/i.exec(req.headers.authorization ?? '')?.[1];
    if (!given || !timingSafeEqual(digest(given), expected)) {
      // Drain the body so the connection ends cleanly.
      req.resume();
      try {
        options.tools.onRejected?.({ reason: given ? 'wrong' : 'missing' });
      } catch {
        // Recording it never breaks the answer.
      }
      return reply(res, 401, { error: 'Unauthorized.' }, { 'www-authenticate': 'Bearer' });
    }
    if (req.method !== 'POST') return reply(res, 405, { error: 'Use POST.' }, { allow: 'POST' });
    const server = mcpServer(options.tools, options.requirement);
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    const entry = {
      close: async () => {
        await transport.close().catch(() => undefined);
        await server.close().catch(() => undefined);
      },
    };
    open.add(entry);
    res.on('close', () => {
      open.delete(entry);
      void entry.close();
    });
    await server.connect(transport);
    await transport.handleRequest(req, res);
  }

  const listener = (req: IncomingMessage, res: ServerResponse) => {
    handle(req, res).catch(() => {
      if (!res.headersSent) reply(res, 500, { error: 'Strukt could not answer.' });
      else res.end();
    });
  };
  const servers: HttpServer[] = [];
  const make = () => {
    const s = createServer(listener);
    // A tool may wait for your answer for a long time (ask_user): no request timeout.
    s.requestTimeout = 0;
    s.headersTimeout = 30_000;
    servers.push(s);
    return s;
  };
  const listen = (s: HttpServer, ...args: unknown[]) =>
    new Promise<void>((resolve, reject) => {
      s.once('error', reject);
      (s.listen as (...a: unknown[]) => void)(...args, () => {
        s.off('error', reject);
        resolve();
      });
    });
  let url: string | null = null;
  try {
    await listen(make(), socketPath);
    chmodSync(socketPath, 0o600);
    if (options.localhost) {
      const s = make();
      await listen(s, 0, '127.0.0.1');
      url = `http://127.0.0.1:${(s.address() as AddressInfo).port}${HOST_ENDPOINT_PATH}`;
    }
  } catch (error) {
    for (const s of servers) s.close();
    rmSync(dir, { recursive: true, force: true });
    throw error;
  }

  return {
    dir,
    socketPath,
    url,
    token,
    get closed() {
      return closed;
    },
    async close() {
      if (closed) return;
      closed = true;
      // Calls in flight end: their requirement waits (approval and question cards) are aborted.
      await Promise.all([...open].map((e) => e.close()));
      open.clear();
      await Promise.all(
        servers.map(
          (s) =>
            new Promise<void>((resolve) => {
              s.close(() => resolve());
              s.closeAllConnections();
            }),
        ),
      );
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
