/**
 * JSON-RPC over JSON lines, as Codex's app-server speaks it on stdio: one message per line, the
 * `jsonrpc` field left out. Strukt sends requests and notifications, answers the requests Codex
 * sends (approvals, questions) and reads its notifications.
 */
import { createInterface } from 'node:readline';
import type { Readable, Writable } from 'node:stream';
import type { RpcError } from './protocol';

/** A JSON-RPC error answer, as an Error. */
export class CodexRpcError extends Error {
  readonly code: number;
  readonly data: unknown;
  constructor(error: RpcError) {
    super(error.message);
    this.name = 'CodexRpcError';
    this.code = error.code;
    this.data = error.data;
  }
}

interface Message {
  id?: number | string;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: RpcError;
}

export type NotificationHandler = (method: string, params: unknown) => void;
export type RequestHandler = (params: unknown, id: number | string) => Promise<unknown>;

export interface Connection {
  request<T = unknown>(method: string, params?: unknown): Promise<T>;
  notify(method: string, params?: unknown): void;
  onNotification(handler: NotificationHandler): void;
  onRequest(method: string, handler: RequestHandler): void;
  /** Rejects what is still waiting and stops reading. */
  close(reason?: Error): void;
}

/** The JSON-RPC code for a method the client doesn't answer. */
export const METHOD_NOT_FOUND = -32601;

export function connect(
  input: Readable,
  output: Writable,
  options: {
    /** Every message both ways, for a replay recording (D25.9). */
    record?: (dir: 'to_server' | 'from_server', message: Message) => void;
  } = {},
): Connection {
  let next = 1;
  let closed: Error | null = null;
  const waiting = new Map<string, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  const notifications: NotificationHandler[] = [];
  const handlers = new Map<string, RequestHandler>();

  const write = (message: Message) => {
    if (closed) return;
    options.record?.('to_server', message);
    output.write(`${JSON.stringify(message)}\n`);
  };

  const lines = createInterface({ input });
  lines.on('line', (line) => {
    if (!line.trim()) return;
    let message: Message;
    try {
      message = JSON.parse(line) as Message;
    } catch {
      return;
    }
    options.record?.('from_server', message);
    if (message.method && message.id !== undefined) return void answer(message);
    if (message.method) {
      for (const h of notifications) h(message.method, message.params);
      return;
    }
    if (message.id === undefined) return;
    const w = waiting.get(String(message.id));
    if (!w) return;
    waiting.delete(String(message.id));
    if (message.error) w.reject(new CodexRpcError(message.error));
    else w.resolve(message.result);
  });

  async function answer(message: Message) {
    const handler = handlers.get(message.method!);
    if (!handler)
      return write({
        id: message.id!,
        error: { code: METHOD_NOT_FOUND, message: `Strukt doesn't answer ${message.method}.` },
      });
    try {
      write({ id: message.id!, result: await handler(message.params, message.id!) });
    } catch (error) {
      write({
        id: message.id!,
        error: { code: -32603, message: error instanceof Error ? error.message : String(error) },
      });
    }
  }

  return {
    request<T>(method: string, params: unknown = {}): Promise<T> {
      if (closed) return Promise.reject(closed);
      const id = next++;
      return new Promise<T>((resolve, reject) => {
        waiting.set(String(id), { resolve: resolve as (v: unknown) => void, reject });
        write({ id, method, params });
      });
    },
    notify(method, params = {}) {
      write({ method, params });
    },
    onNotification(handler) {
      notifications.push(handler);
    },
    onRequest(method, handler) {
      handlers.set(method, handler);
    },
    close(reason = new Error('The connection closed.')) {
      if (closed) return;
      closed = reason;
      lines.close();
      for (const w of waiting.values()) w.reject(reason);
      waiting.clear();
    },
  };
}
