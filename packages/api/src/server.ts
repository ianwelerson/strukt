import { TRPCError } from '@trpc/server';
import { createHTTPHandler } from '@trpc/server/adapters/standalone';
import { applyWSSHandler } from '@trpc/server/adapters/ws';
import { MAX_SOCKET_PATH } from '@strukt/shared';
import { timingSafeEqual } from 'node:crypto';
import { chmodSync, existsSync, unlinkSync } from 'node:fs';
import { createServer, type IncomingMessage } from 'node:http';
import { WebSocketServer } from 'ws';
import { API_PATH } from './constants';
import { appRouter } from './router';
import type { ApiContext } from './trpc';

export interface ApiServerOptions {
  socketPath: string;
  /** Required as `Authorization: Bearer <token>` on every request and WebSocket upgrade. */
  token: string;
  context: Omit<ApiContext, 'daemon'> & { daemon: Omit<ApiContext['daemon'], 'connections'> };
}

export interface ApiServer {
  /** Open WebSocket connections. */
  connections(): number;
  close(): Promise<void>;
}

export function isAuthorized(req: IncomingMessage, token: string): boolean {
  const header = req.headers.authorization;
  if (typeof header !== 'string' || !header.startsWith('Bearer ')) return false;
  const given = Buffer.from(header.slice('Bearer '.length));
  const expected = Buffer.from(token);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

const UNAUTHORIZED_MESSAGE = 'This call needs the daemon token. Connect with the strukt app or CLI.';

/**
 * Serves the router on a Unix socket only you can open (0600). Queries and mutations go over
 * HTTP; subscriptions over a WebSocket on the same socket. Every request must carry the token.
 */
export async function startApiServer(options: ApiServerOptions): Promise<ApiServer> {
  const { socketPath, token } = options;
  if (socketPath.length > MAX_SOCKET_PATH) {
    throw new Error(
      `Socket path is ${socketPath.length} characters; macOS allows ${MAX_SOCKET_PATH}: ${socketPath}`,
    );
  }
  const wss = new WebSocketServer({ noServer: true });
  const context: ApiContext = {
    ...options.context,
    daemon: { ...options.context.daemon, connections: () => wss.clients.size },
  };

  const createContext = ({ req }: { req: IncomingMessage }): ApiContext => {
    if (!isAuthorized(req, token))
      throw new TRPCError({ code: 'UNAUTHORIZED', message: UNAUTHORIZED_MESSAGE });
    return context;
  };

  const handler = createHTTPHandler({ router: appRouter, createContext, basePath: `${API_PATH}/` });
  const server = createServer((req, res) => {
    if (!req.url?.startsWith(`${API_PATH}/`)) {
      res.writeHead(404, { 'content-type': 'text/plain' }).end('Not found');
      return;
    }
    handler(req, res);
  });

  applyWSSHandler({ wss, router: appRouter, createContext, keepAlive: { enabled: true } });

  server.on('upgrade', (req, socket, head) => {
    if (!req.url?.startsWith(API_PATH) || !isAuthorized(req, token)) {
      socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
      return;
    }
    wss.handleUpgrade(req, socket, head, (client) => wss.emit('connection', client, req));
  });

  if (existsSync(socketPath)) unlinkSync(socketPath);
  // Create the socket with no group/other access from the first moment, then make sure.
  const previous = process.umask(0o177);
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(socketPath, () => {
        server.off('error', reject);
        resolve();
      });
    });
  } finally {
    process.umask(previous);
  }
  chmodSync(socketPath, 0o600);

  return {
    connections: () => wss.clients.size,
    async close() {
      for (const client of wss.clients) client.terminate();
      wss.close();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      if (existsSync(socketPath)) unlinkSync(socketPath);
    },
  };
}
