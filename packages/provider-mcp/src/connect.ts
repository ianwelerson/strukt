import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import { UnauthorizedError, type OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js';
import {
  ResourceListChangedNotificationSchema,
  ToolListChangedNotificationSchema,
} from '@modelcontextprotocol/sdk/types.js';
import { authFailureOf, reasonTail, withoutRawBody } from './authFailure';
import {
  abortError,
  missingProgramText,
  resolveCommand,
  StruktError,
  type ResolvedCommand,
} from '@strukt/shared';

/** One tool a server offers, as it lists it, with everything it says about itself. */
export interface McpTool {
  name: string;
  /** Its name for people, when it gives one. */
  title?: string;
  description: string;
  /** The JSON Schema of its arguments. */
  inputSchema: Record<string, unknown>;
  /** The JSON Schema of its structured result, when it promises one. */
  outputSchema?: Record<string, unknown>;
  /**
   * Hints about what it does. Untrusted (the spec says so): only a server you confirmed says
   * them, and they stay hints.
   */
  annotations?: McpToolAnnotations;
  /** How it runs (task support), as the server says. */
  execution?: Record<string, unknown>;
}

export interface McpToolAnnotations {
  title?: string;
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
  openWorldHint?: boolean;
}

/** A resource or a resource template a server offers. */
export interface McpResource {
  kind: 'resource' | 'template';
  /** The URI, or the URI template for a template. */
  uri: string;
  name: string;
  title?: string;
  description?: string;
  mimeType?: string;
}

const HINTS = ['readOnlyHint', 'destructiveHint', 'idempotentHint', 'openWorldHint'] as const;
const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** A listed tool, kept whole: title, annotations, output schema and execution too. */
export function toolOf(t: Record<string, unknown>): McpTool {
  const a = isObj(t.annotations) ? t.annotations : null;
  const annotations: McpToolAnnotations = {};
  if (a) {
    if (typeof a.title === 'string') annotations.title = a.title.slice(0, 200);
    for (const h of HINTS) if (typeof a[h] === 'boolean') annotations[h] = a[h];
  }
  return {
    name: String(t.name),
    ...(typeof t.title === 'string' && t.title ? { title: t.title.slice(0, 200) } : {}),
    description: typeof t.description === 'string' ? t.description : '',
    inputSchema: isObj(t.inputSchema) ? t.inputSchema : { type: 'object' },
    ...(isObj(t.outputSchema) ? { outputSchema: t.outputSchema } : {}),
    ...(Object.keys(annotations).length ? { annotations } : {}),
    ...(isObj(t.execution) ? { execution: t.execution } : {}),
  };
}

export interface McpToolResult {
  isError: boolean;
  /** The text parts, joined. */
  text: string;
  /** The tool's structured result, when it gives one. */
  structured?: unknown;
}

/** What reading a resource gave back. Binary parts are left out. */
export interface McpResourceRead {
  /** The text parts, joined with newlines. */
  text: string;
  /** A single JSON part (`application/json`, `…+json`), parsed. */
  structured?: unknown;
}

/** Text a resource read keeps, at most. */
export const MAX_RESOURCE_TEXT = 1_000_000;

/** Where to reach a server, with its secrets filled in. Never logged or stored. */
export type McpTarget =
  | {
      transport: 'stdio';
      command: string;
      args: readonly string[];
      env: Readonly<Record<string, string>>;
    }
  | {
      transport: 'http' | 'sse';
      url: string;
      headers: Readonly<Record<string, string>>;
      /** Signs in with OAuth: the SDK asks it for tokens and refreshes them. */
      authProvider?: OAuthClientProvider;
    };

/** Pages of tools Strukt reads from one server, at most. */
export const MAX_TOOL_PAGES = 50;
/** A server's tools; `more` when it listed more pages than Strukt reads. */
export type McpToolList = McpTool[] & { more?: true };

/** What a server says about itself when it connects. */
export interface McpServerAbout {
  name: string;
  version: string;
  title?: string;
  description?: string;
  /** The server's instructions for clients, when it gives them. */
  instructions?: string;
}

/** How one request may be cut short. */
export interface McpCallOptions {
  signal?: AbortSignal;
  /** The request's own timeout, when the caller sets one. */
  timeoutMs?: number;
}

export interface McpConnection {
  readonly server: McpServerAbout | null;
  /** Every tool, page by page, up to MAX_TOOL_PAGES pages; `more` when the server has more. */
  listTools(): Promise<McpToolList>;
  /** Resources and templates; empty when the server has no resources capability. */
  listResources(): Promise<McpResource[]>;
  /** Calls one tool. `options.signal` cancels the request (a timeout, a sleep, Stop). */
  callTool(name: string, args: Record<string, unknown>, options?: McpCallOptions): Promise<McpToolResult>;
  /** Reads one resource (`resources/read`): its text parts, and a JSON one parsed. */
  readResource(uri: string, options?: McpCallOptions): Promise<McpResourceRead>;
  /**
   * Calls `listener` when the server says its tools or resources changed (`list_changed`).
   * Optional: fakes and older connectors leave it out.
   */
  onListChanged?(listener: () => void): void;
  close(): Promise<void>;
}

/** Opens a connection to a server. The app's runs the program or calls the URL; tests use memory. */
export type McpConnector = (target: McpTarget) => Promise<McpConnection>;

/** Why a server can't be used: `needs_auth` when it turned the sign-in down. */
export class McpConnectError extends StruktError {
  constructor(
    message: string,
    readonly reason: 'failed' | 'needs_auth',
    options?: { cause?: unknown; authReason?: string | null },
  ) {
    super(reason === 'needs_auth' ? 'UNAUTHORIZED' : 'UNAVAILABLE', message, options);
    this.authReason = options?.authReason ?? null;
  }
  /** The server's own short reason for turning the sign-in down ("user or token not found"). */
  readonly authReason: string | null;
}

const CLIENT_INFO = { name: 'strukt', version: '0.0.0' };

/**
 * A transport's failure in plain words. A sign-in turned down is told by the HTTP status the
 * transport carries (401 or 403 on its error's `code`), the SDK's UnauthorizedError, or Strukt's
 * own sign-in. Never by words in a message: "Issue #401 not found" is no sign-in. JSON-RPC errors
 * have negative codes, so they never read as one.
 */
export function plainError(error: unknown, target: McpTarget): McpConnectError {
  const e = error as { code?: unknown; message?: unknown; name?: unknown };
  const message = typeof e?.message === 'string' ? e.message : String(error);
  const code = typeof e?.code === 'number' ? e.code : undefined;
  // The SDK's OAuth client: a refusal (401, 403, invalid_grant…) or a body it couldn't read.
  const auth = authFailureOf(error);
  if (auth?.rejected)
    return new McpConnectError(`The server rejected the sign-in${reasonTail(auth)}.`, 'needs_auth', {
      cause: error,
      authReason: auth.reason,
    });
  if (auth)
    return new McpConnectError(
      `The server's sign-in answered with an error${auth.status ? ` (HTTP ${auth.status})` : ''}${reasonTail(auth)}.`,
      'failed',
      { cause: error },
    );
  if (
    code === 401 ||
    code === 403 ||
    error instanceof UnauthorizedError ||
    e?.name === 'UnauthorizedError' ||
    (error instanceof StruktError && error.code === 'UNAUTHORIZED')
  )
    return new McpConnectError('The server turned the sign-in down. Check its token.', 'needs_auth', {
      cause: error,
    });
  if (target.transport === 'stdio' && (e?.code === 'ENOENT' || /ENOENT/.test(message)))
    return new McpConnectError(missingCommand(target.command), 'failed', { cause: error });
  return new McpConnectError(`The server didn't answer: ${withoutRawBody(message).slice(0, 300)}`, 'failed', {
    cause: error,
  });
}

/** The SDK's request options for a call: its signal, and its timeout when the caller set one. */
const requestOptions = (o: McpCallOptions | undefined) =>
  o && (o.signal || o.timeoutMs)
    ? { ...(o.signal ? { signal: o.signal } : {}), ...(o.timeoutMs ? { timeout: o.timeoutMs } : {}) }
    : undefined;

/** A connection over any MCP transport. */
export async function connectTransport(transport: Transport, target: McpTarget): Promise<McpConnection> {
  const client = new Client(CLIENT_INFO);
  try {
    await client.connect(transport);
  } catch (error) {
    await client.close().catch(() => {});
    throw plainError(error, target);
  }
  // A server whose tools or resources change says so; whoever holds the connection lists again.
  const listeners = new Set<() => void>();
  const changed = () => {
    for (const l of listeners) l();
  };
  client.setNotificationHandler(ToolListChangedNotificationSchema, changed);
  client.setNotificationHandler(ResourceListChangedNotificationSchema, changed);
  const info = client.getServerVersion();
  const text = (v: unknown, max: number) =>
    typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined;
  const instructions = text(client.getInstructions(), 4000);
  const title = text(info?.title, 200);
  const description = text((info as { description?: unknown } | undefined)?.description, 2000);
  return {
    server: info
      ? {
          name: info.name,
          version: info.version,
          ...(title ? { title } : {}),
          ...(description ? { description } : {}),
          ...(instructions ? { instructions } : {}),
        }
      : null,
    async listTools() {
      // A server with only resources (or prompts) has no tools to list: asking it fails.
      if (!client.getServerCapabilities()?.tools) return [];
      const tools: McpToolList = [];
      let cursor: string | undefined;
      for (let page = 0; page < MAX_TOOL_PAGES; page++) {
        const res = await client.listTools(cursor ? { cursor } : {}).catch((e: unknown) => {
          throw plainError(e, target);
        });
        for (const t of res.tools) tools.push(toolOf(t as unknown as Record<string, unknown>));
        cursor = res.nextCursor;
        if (!cursor) break;
      }
      // Still more pages: say so, rather than act as if these were all its tools.
      if (cursor) tools.more = true;
      return tools;
    },
    async listResources() {
      if (!client.getServerCapabilities()?.resources) return [];
      const out: McpResource[] = [];
      const str = (v: unknown) => (typeof v === 'string' && v ? v : undefined);
      const pick = (r: Record<string, unknown>, kind: McpResource['kind'], uri: unknown): McpResource => ({
        kind,
        uri: String(uri),
        name: String(r.name ?? uri),
        ...(str(r.title) ? { title: str(r.title)! } : {}),
        ...(str(r.description) ? { description: str(r.description)!.slice(0, 2000) } : {}),
        ...(str(r.mimeType) ? { mimeType: str(r.mimeType)! } : {}),
      });
      let cursor: string | undefined;
      for (let page = 0; page < 10; page++) {
        const res = await client.listResources(cursor ? { cursor } : {}).catch(() => null);
        if (!res) break;
        for (const r of res.resources) out.push(pick(r as Record<string, unknown>, 'resource', r.uri));
        cursor = res.nextCursor;
        if (!cursor) break;
      }
      let next: string | undefined;
      for (let page = 0; page < 10; page++) {
        const res = await client.listResourceTemplates(next ? { cursor: next } : {}).catch(() => null);
        if (!res) break;
        for (const r of res.resourceTemplates)
          out.push(pick(r as Record<string, unknown>, 'template', r.uriTemplate));
        next = res.nextCursor;
        if (!next) break;
      }
      return out.slice(0, 500);
    },
    async callTool(name, args, options) {
      const res = await client
        .callTool({ name, arguments: args }, undefined, requestOptions(options))
        .catch((e: unknown) => {
          throw options?.signal?.aborted ? abortError(options.signal) : plainError(e, target);
        });
      const content = Array.isArray(res.content) ? (res.content as { type: string; text?: string }[]) : [];
      const text = content
        .filter((c) => c.type === 'text' && typeof c.text === 'string')
        .map((c) => c.text)
        .join('\n');
      return {
        isError: res.isError === true,
        text,
        ...(res.structuredContent !== undefined ? { structured: res.structuredContent } : {}),
      };
    },
    async readResource(uri, options) {
      const res = await client.readResource({ uri }, requestOptions(options)).catch((e: unknown) => {
        throw options?.signal?.aborted ? abortError(options.signal) : plainError(e, target);
      });
      const parts = (Array.isArray(res.contents) ? res.contents : []).filter(
        (c): c is typeof c & { text: string } => typeof (c as { text?: unknown }).text === 'string',
      );
      const text = parts
        .map((c) => c.text)
        .join('\n')
        .slice(0, MAX_RESOURCE_TEXT);
      let structured: unknown;
      const only = parts.length === 1 ? parts[0] : undefined;
      if (only && /(^|[/+])json\b/i.test(only.mimeType ?? ''))
        try {
          structured = JSON.parse(only.text);
        } catch {
          // Not JSON after all: the text stays.
        }
      return { text, ...(structured !== undefined ? { structured } : {}) };
    },
    onListChanged(listener) {
      listeners.add(listener);
    },
    close: () => client.close(),
  };
}

/**
 * The app's connector: starts a stdio server as a child process (with `STRUKT_PROCESS=mcp`
 * already in its env and only the basic environment inherited), or calls its URL.
 */
export function processConnector(
  options: {
    cwd?: string;
    /** Finds the program each time it starts (tests pass a fake). Default: the disk and login shell. */
    resolve?: (command: string) => Promise<ResolvedCommand>;
  } = {},
): McpConnector {
  const resolve = options.resolve ?? ((command: string) => resolveCommand(command));
  return async (target) => {
    if (target.transport === 'stdio') {
      // Looked up again on every start: a tool installed after the engine started is found.
      const found = await resolve(target.command);
      if (!found.command) throw new McpConnectError(missingCommand(target.command), 'failed');
      const transport = new StdioClientTransport({
        command: found.command,
        args: [...target.args],
        env: { PATH: found.path, ...target.env, STRUKT_PROCESS: 'mcp' },
        stderr: 'ignore',
        ...(options.cwd ? { cwd: options.cwd } : {}),
      });
      return connectTransport(transport, target);
    }
    const url = new URL(target.url);
    const requestInit = { headers: { ...target.headers } };
    const auth = target.authProvider ? { authProvider: target.authProvider } : {};
    const transport =
      target.transport === 'http'
        ? new StreamableHTTPClientTransport(url, { requestInit, ...auth })
        : new SSEClientTransport(url, { requestInit, ...auth });
    return connectTransport(transport, target);
  };
}

/** Why a server's program didn't start: it isn't here, and what to install for it. */
export function missingCommand(command: string): string {
  return missingProgramText(command, 'check the server again');
}

/** Whether a server's last error is its program missing (`missingCommand`'s words). */
export const isMissingCommand = (error: string | null | undefined): boolean =>
  Boolean(error && /isn't installed on this Mac\./.test(error));
