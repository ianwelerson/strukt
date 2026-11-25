import {
  createTRPCClient,
  createWSClient,
  httpBatchLink,
  splitLink,
  wsLink,
  type TRPCClient,
} from '@trpc/client';
import { request } from 'node:http';
import { WebSocket } from 'ws';
import type { AppRouter } from './router';
import { API_PATH } from './constants';

/** Host name used in URLs; the socket path decides where requests really go. */
const HOST = 'http://strukt.local';

/** A `fetch` that sends every request to a Unix socket instead of the network. */
export function unixFetch(socketPath: string): typeof fetch {
  return async (input, init) => {
    const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
    const headers = new Headers(init?.headers);
    const body = init?.body == null ? undefined : String(init.body);
    if (body !== undefined) headers.set('content-length', String(Buffer.byteLength(body)));
    return new Promise<Response>((resolve, reject) => {
      const req = request(
        {
          socketPath,
          path: url.pathname + url.search,
          method: init?.method ?? 'GET',
          headers: Object.fromEntries(headers.entries()),
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (c: Buffer) => chunks.push(c));
          res.on('end', () => {
            const responseHeaders = new Headers();
            for (const [k, v] of Object.entries(res.headers)) {
              if (v !== undefined) responseHeaders.set(k, Array.isArray(v) ? v.join(', ') : v);
            }
            resolve(
              new Response(Buffer.concat(chunks), {
                status: res.statusCode ?? 500,
                headers: responseHeaders,
              }),
            );
          });
          res.on('error', reject);
        },
      );
      req.on('error', reject);
      init?.signal?.addEventListener('abort', () => req.destroy(new Error('aborted')), { once: true });
      if (body !== undefined) req.write(body);
      req.end();
    });
  };
}

export interface DaemonClientOptions {
  socketPath: string;
  token: string;
  /** Called when the subscription connection closes (daemon stopped, token rejected). */
  onDisconnect?: () => void;
}

export interface DaemonClient {
  api: TRPCClient<AppRouter>;
  close(): Promise<void>;
}

/**
 * A typed client for the daemon. Queries and mutations use HTTP over the socket; subscriptions
 * open one WebSocket on first use, with the same token.
 */
export function createDaemonClient(options: DaemonClientOptions): DaemonClient {
  const { socketPath, token } = options;
  const authorization = `Bearer ${token}`;

  class SocketWebSocket extends WebSocket {
    constructor() {
      super(`ws+unix://${socketPath}:${API_PATH}`, { headers: { authorization } });
    }
  }

  const ws = createWSClient({
    url: `ws://strukt.local${API_PATH}`,
    WebSocket: SocketWebSocket as unknown as typeof globalThis.WebSocket,
    lazy: { enabled: true, closeMs: 1000 },
    retryDelayMs: (attempt) => Math.min(250 * 2 ** attempt, 5000),
    onClose: () => options.onDisconnect?.(),
  });

  const api = createTRPCClient<AppRouter>({
    links: [
      splitLink({
        condition: (op) => op.type === 'subscription',
        true: wsLink({ client: ws }),
        false: httpBatchLink({
          url: `${HOST}${API_PATH}`,
          fetch: unixFetch(socketPath),
          headers: { authorization },
        }),
      }),
    ],
  });

  return {
    api,
    async close() {
      await ws.close();
    },
  };
}
