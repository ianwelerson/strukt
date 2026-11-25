import { createServer, type IncomingHttpHeaders } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface FakeRequest {
  method: string;
  path: string;
  query: URLSearchParams;
  headers: IncomingHttpHeaders;
  body: unknown;
}

export interface FakeResponse {
  status?: number;
  /** Sent as JSON. */
  body?: unknown;
  /**
   * Sent as it is, in place of `body`: an HTML error page from a proxy, truncated JSON, plain
   * text. Its type comes from `contentType` (default `text/plain`).
   */
  raw?: string;
  contentType?: string;
  headers?: Record<string, string>;
  /** Waits this long before answering, as a slow service does. */
  delayMs?: number;
  /** Never answers: the request waits until the caller gives up (a timeout). */
  hang?: boolean;
  /**
   * Drops the connection without an answer, as a reset connection does. With `raw`, sends the
   * headers and that much of the body first, then drops it mid-answer.
   */
  reset?: boolean;
}

/** What answers a request: at once, or after some work of its own. */
export type FakeHandler = (req: FakeRequest) => FakeResponse | Promise<FakeResponse>;

export interface FakeServer {
  /** http://127.0.0.1:<port> */
  url: string;
  requests: FakeRequest[];
  close(): Promise<void>;
}

/**
 * A local HTTP server that answers from a handler, for testing providers against recorded
 * fixtures. It listens on 127.0.0.1 only; nothing reaches the network.
 */
export async function startFakeServer(handler: FakeHandler): Promise<FakeServer> {
  const requests: FakeRequest[] = [];
  const timers = new Set<NodeJS.Timeout>();
  const wait = (ms: number) =>
    new Promise<void>((resolve) => {
      const t = setTimeout(() => {
        timers.delete(t);
        resolve();
      }, ms);
      timers.add(t);
    });
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      const raw = Buffer.concat(chunks).toString('utf8');
      let body: unknown;
      try {
        body = raw ? JSON.parse(raw) : undefined;
      } catch {
        body = raw;
      }
      const request: FakeRequest = {
        method: req.method ?? 'GET',
        path: url.pathname,
        query: url.searchParams,
        headers: req.headers,
        body,
      };
      requests.push(request);
      void (async () => {
        let answer: FakeResponse;
        try {
          answer = await handler(request);
        } catch (error) {
          answer = {
            status: 500,
            body: { message: error instanceof Error ? error.message : String(error) },
          };
        }
        if (answer.delayMs) await wait(answer.delayMs);
        if (answer.hang) return;
        if (answer.reset && answer.raw === undefined) {
          req.socket.destroy();
          return;
        }
        const text = answer.raw ?? (answer.body === undefined ? '' : JSON.stringify(answer.body));
        const type = answer.raw === undefined ? 'application/json' : (answer.contentType ?? 'text/plain');
        res.writeHead(answer.status ?? 200, {
          'content-type': type,
          // Promise a longer body than is sent, so the reader sees a cut answer, not a short one.
          ...(answer.reset ? { 'content-length': String(Buffer.byteLength(text) + 64) } : {}),
          ...answer.headers,
        });
        if (answer.reset) {
          res.write(text);
          setImmediate(() => req.socket.destroy());
          return;
        }
        res.end(text);
      })();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    requests,
    close: () =>
      new Promise((resolve) => {
        for (const t of timers) clearTimeout(t);
        timers.clear();
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

/**
 * A handler that answers each `METHOD /path` from a script: the first request gets the first
 * answer, the next the second, and the last answer repeats. So page 1, page 2 and a retry can
 * each answer differently. A path the script doesn't name goes to `otherwise` (default: 404).
 */
export function scriptedAnswers(
  script: Record<string, readonly FakeResponse[]>,
  otherwise: FakeHandler = () => ({ status: 404, body: { message: 'Not Found' } }),
): FakeHandler & { served: (key: string) => number } {
  const count = new Map<string, number>();
  const handler = (req: FakeRequest) => {
    const key = `${req.method} ${req.path}`;
    const answers = script[key];
    if (!answers?.length) return otherwise(req);
    const n = count.get(key) ?? 0;
    count.set(key, n + 1);
    return answers[Math.min(n, answers.length - 1)]!;
  };
  return Object.assign(handler, { served: (key: string) => count.get(key) ?? 0 });
}
