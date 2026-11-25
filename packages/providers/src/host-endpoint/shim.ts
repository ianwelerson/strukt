/**
 * The stdio shim (D23.3): a small command an agent starts as a stdio MCP server, for agents that
 * take only stdio servers. Each JSON-RPC line it reads goes to the session's endpoint over its
 * unix socket (or localhost), with the bearer token, and each answer comes back as a line.
 *
 * It is handed the endpoint and token in its environment, which the agent got in its MCP config
 * over stdin: STRUKT_MCP_SOCKET (or STRUKT_MCP_URL) and STRUKT_MCP_TOKEN. It drops the token from
 * its environment once read and never prints it.
 *
 * Node builtins and erasable TypeScript only: Node runs this file as is in development, and the
 * packaged app ships it bundled as `runtime/dist/mcp-shim.mjs`. Nothing else imports it at run
 * time (the engine names it by path), so its `import.meta.main` check never runs in the engine.
 */
import { request } from 'node:http';
import { createInterface } from 'node:readline';

export interface ShimOptions {
  /** The endpoint's unix socket. */
  socketPath?: string;
  /** Or its localhost URL. */
  url?: string;
  token: string;
  input: NodeJS.ReadableStream;
  output: NodeJS.WritableStream;
  /** Problems worth a line on stderr. Never gets the token. */
  log?: (line: string) => void;
}

interface Reply {
  status: number;
  type: string;
  body: string;
  sessionId: string | undefined;
}

type Message = { jsonrpc?: string; id?: string | number | null; method?: string; result?: unknown };

/** JSON-RPC answers in a response body: plain JSON (one or a batch), or server-sent events. */
export function messagesIn(type: string, body: string): unknown[] {
  if (!body.trim()) return [];
  if (type.includes('text/event-stream')) {
    const out: unknown[] = [];
    for (const event of body.split(/\r?\n\r?\n/)) {
      const data = event
        .split(/\r?\n/)
        .filter((l) => l.startsWith('data:'))
        .map((l) => l.slice(5).replace(/^ /, ''))
        .join('\n');
      if (!data) continue;
      try {
        out.push(JSON.parse(data));
      } catch {
        // Not a message (a comment or keep-alive).
      }
    }
    return out;
  }
  const parsed = JSON.parse(body) as unknown;
  return Array.isArray(parsed) ? parsed : [parsed];
}

/** Bridges stdio to the endpoint until the input ends and every request has its answer. */
export function runShim(options: ShimOptions): Promise<void> {
  const target = options.url ? new URL(options.url) : null;
  let protocolVersion: string | undefined;
  let sessionId: string | undefined;
  const pending = new Set<Promise<void>>();
  const write = (message: unknown) => options.output.write(`${JSON.stringify(message)}\n`);
  const fail = (id: Message['id'], code: number, message: string) => {
    // Notifications get no answer.
    if (id === undefined) return;
    write({ jsonrpc: '2.0', id, error: { code, message } });
  };

  const post = (body: string): Promise<Reply> =>
    new Promise((resolve, reject) => {
      const headers: Record<string, string> = {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        authorization: `Bearer ${options.token}`,
        'content-length': String(Buffer.byteLength(body)),
      };
      if (protocolVersion) headers['mcp-protocol-version'] = protocolVersion;
      if (sessionId) headers['mcp-session-id'] = sessionId;
      const req = request(
        target
          ? { host: target.hostname, port: target.port, path: target.pathname, method: 'POST', headers }
          : { socketPath: options.socketPath, path: '/mcp', method: 'POST', headers },
        (res) => {
          let text = '';
          res.setEncoding('utf8');
          res.on('data', (c: string) => (text += c));
          res.on('end', () =>
            resolve({
              status: res.statusCode ?? 0,
              type: String(res.headers['content-type'] ?? ''),
              body: text,
              sessionId:
                typeof res.headers['mcp-session-id'] === 'string' ? res.headers['mcp-session-id'] : undefined,
            }),
          );
          res.on('error', reject);
        },
      );
      req.on('error', reject);
      req.end(body);
    });

  async function forward(line: string) {
    let message: Message;
    try {
      message = JSON.parse(line) as Message;
    } catch {
      write({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
      return;
    }
    let reply: Reply;
    try {
      reply = await post(line);
    } catch (error) {
      options.log?.(
        `strukt-mcp-shim: can't reach Strukt (${(error as NodeJS.ErrnoException).code ?? 'error'})`,
      );
      fail(message.id, -32000, "Strukt's tools aren't available: the session has ended.");
      return;
    }
    if (reply.sessionId) sessionId = reply.sessionId;
    if (reply.status === 401) {
      options.log?.('strukt-mcp-shim: Strukt refused the token');
      fail(message.id, -32001, 'Strukt refused this session’s token.');
      return;
    }
    if (reply.status === 202) return;
    if (reply.status < 200 || reply.status >= 300) {
      let text = `Strukt answered ${reply.status}.`;
      try {
        const parsed = JSON.parse(reply.body) as { error?: unknown };
        // The endpoint's own errors are JSON-RPC answers too: pass them on as they are.
        if (parsed && typeof parsed === 'object' && 'jsonrpc' in parsed) {
          write(parsed);
          return;
        }
        if (typeof parsed.error === 'string') text = parsed.error;
      } catch {
        // Not JSON: the status says enough.
      }
      fail(message.id, -32000, text);
      return;
    }
    let answers: unknown[];
    try {
      answers = messagesIn(reply.type, reply.body);
    } catch {
      fail(message.id, -32000, 'Strukt’s answer couldn’t be read.');
      return;
    }
    for (const a of answers) {
      const r = a as Message;
      if (message.method === 'initialize' && r.result && typeof r.result === 'object') {
        const v = (r.result as { protocolVersion?: unknown }).protocolVersion;
        if (typeof v === 'string') protocolVersion = v;
      }
      write(a);
    }
  }

  return new Promise((resolve) => {
    const lines = createInterface({ input: options.input, crlfDelay: Infinity });
    lines.on('line', (line) => {
      if (!line.trim()) return;
      const p = forward(line).finally(() => pending.delete(p));
      pending.add(p);
    });
    lines.on('close', () => {
      void Promise.allSettled([...pending]).then(() => resolve());
    });
  });
}

/** Runs the shim from its environment. Exit code 2 when it wasn't handed an endpoint. */
async function main(): Promise<number> {
  const socketPath = process.env.STRUKT_MCP_SOCKET;
  const url = process.env.STRUKT_MCP_URL;
  const token = process.env.STRUKT_MCP_TOKEN ?? '';
  delete process.env.STRUKT_MCP_TOKEN;
  if (!token || (!socketPath && !url)) {
    process.stderr.write('strukt-mcp-shim: start it from a Strukt session; it has no endpoint.\n');
    return 2;
  }
  await runShim({
    ...(socketPath ? { socketPath } : {}),
    ...(url && !socketPath ? { url } : {}),
    token,
    input: process.stdin,
    output: process.stdout,
    log: (line) => process.stderr.write(`${line}\n`),
  });
  return 0;
}

if (import.meta.main) process.exitCode = await main();
