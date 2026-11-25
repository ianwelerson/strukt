import type { NetResolver } from '@strukt/shared';
import type { ApiSender } from './request';

/**
 * A fake HTTP API for tests: routes by path, every request recorded. It never opens a socket,
 * and names resolve only through the fake resolver, so the guard runs as it does for real.
 */
export interface FakeApiRequest {
  url: URL;
  method: string;
  headers: Record<string, string>;
  body?: string;
  address: string;
}

export interface FakeApiReply {
  status?: number;
  headers?: Record<string, string>;
  body?: unknown;
  /** Waits this long before answering (honors the call's timeout). */
  delayMs?: number;
}

export type FakeApiRoute = (req: FakeApiRequest) => FakeApiReply | Promise<FakeApiReply>;

export function fakeApi(routes: Record<string, FakeApiRoute>) {
  const requests: FakeApiRequest[] = [];
  const send: ApiSender = async ({ url, pinned, method, headers, body, signal }) => {
    const req: FakeApiRequest = {
      url,
      method,
      headers,
      ...(body !== undefined ? { body } : {}),
      address: pinned.address,
    };
    requests.push(req);
    const route = routes[`${url.host}${url.pathname}`] ?? routes[url.pathname];
    const reply: FakeApiReply = route ? await route(req) : { status: 404, body: 'Not found' };
    if (reply.delayMs)
      await new Promise<void>((resolve, reject) => {
        const t = setTimeout(resolve, reply.delayMs);
        signal.addEventListener('abort', () => {
          clearTimeout(t);
          reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
        });
      });
    const text =
      reply.body === undefined
        ? ''
        : typeof reply.body === 'string'
          ? reply.body
          : JSON.stringify(reply.body);
    return {
      status: reply.status ?? 200,
      headers: {
        'content-type': typeof reply.body === 'string' ? 'text/plain' : 'application/json',
        ...Object.fromEntries(Object.entries(reply.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v])),
      },
      body: (async function* () {
        // In chunks, so the byte cap is tested as the body streams.
        for (let i = 0; i < text.length; i += 64 * 1024) yield text.slice(i, i + 64 * 1024);
      })(),
    };
  };
  return { send, requests };
}

/** Names that resolve to the given addresses; anything else isn't found. */
export const fakeResolver =
  (map: Record<string, string | string[]>): NetResolver =>
  async (host) => {
    const found = map[host];
    if (!found) throw new Error(`ENOTFOUND ${host}`);
    return (Array.isArray(found) ? found : [found]).map((address) => ({
      address,
      family: address.includes(':') ? 6 : 4,
    }));
  };
