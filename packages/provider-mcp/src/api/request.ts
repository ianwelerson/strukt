import { request as httpRequest, type IncomingHttpHeaders } from 'node:http';
import { request as httpsRequest } from 'node:https';
import type { LookupFunction } from 'node:net';
import {
  API_MAX_BYTES,
  guardUrl,
  NetGuardError,
  systemResolver,
  type ApiPagination,
  type NetResolver,
  type PinnedAddress,
} from '@strukt/shared';

/**
 * One API source call (ADR 0028): the guard checks the address and every redirect and next page,
 * the connection goes to the address the guard checked, the body is cut off at a byte cap before
 * it is parsed, pages are followed up to a cap, and every secret value is taken out of what comes
 * back, so neither an error nor a row can carry one.
 */

/** What goes out on the wire, with the secrets filled in. Never logged or kept. */
export interface ApiCall {
  /** The source's name, for messages: "Analytics answered 401." */
  name: string;
  url: string;
  method: string;
  headers: Record<string, string>;
  query: Record<string, string>;
  body?: unknown;
  timeoutMs: number;
  pagination: ApiPagination;
  maxPages: number;
  /** The secret values, taken out of everything that comes back. */
  secrets: readonly string[];
  maxBytes?: number;
  /** Cancels the call (a sleep, a dropped connection, Stop). */
  signal?: AbortSignal;
}

/** A response as the sender gives it: its status, headers and body as it streams. */
export interface ApiResponse {
  status: number;
  headers: IncomingHttpHeaders;
  body: AsyncIterable<Uint8Array | string>;
  /** Stops reading (the cap was reached). */
  destroy?: () => void;
}

/** Sends one request to the pinned address. Tests pass a fake; the app's uses node's http. */
export type ApiSender = (req: {
  url: URL;
  pinned: PinnedAddress;
  method: string;
  headers: Record<string, string>;
  body?: string;
  signal: AbortSignal;
}) => Promise<ApiResponse>;

export interface ApiDeps {
  resolve?: NetResolver;
  send?: ApiSender;
}

/** What a call gave back, with secrets taken out. */
export interface ApiResult {
  /** The parsed JSON (pages merged into `{ items, pages }`), or undefined when it isn't JSON. */
  structured?: unknown;
  /** The body as text, cut at the text cap. */
  text: string;
  status: number;
  pages: number;
  /** More pages were there than the cap reads. */
  more: boolean;
  contentType: string;
}

/** Why a call failed, by kind, so the host can mark the source and the engine back off. */
export class ApiCallError extends Error {
  constructor(
    message: string,
    readonly kind: 'auth' | 'rate_limited' | 'unavailable' | 'timeout' | 'refused' | 'answer',
    readonly retryAfterS?: number,
  ) {
    super(message);
  }
}

const MAX_REDIRECTS = 5;
/** Text kept for the agent and the text read rules. */
export const MAX_API_TEXT = 1_000_000;

/** The app's sender: node's http or https, connecting only to the address the guard checked. */
export const nodeSender: ApiSender = ({ url, pinned, method, headers, body, signal }) =>
  new Promise((resolve, reject) => {
    // Never a second lookup: the name always "resolves" to the address that passed the guard.
    const lookup: LookupFunction = (_host, options, callback) => {
      if ((options as { all?: boolean }).all)
        (callback as (e: null, a: { address: string; family: number }[]) => void)(null, [
          { address: pinned.address, family: pinned.family },
        ]);
      else callback(null, pinned.address, pinned.family);
    };
    const send = url.protocol === 'https:' ? httpsRequest : httpRequest;
    const req = send(
      url,
      {
        method,
        headers: { ...headers, ...(body !== undefined ? { 'content-length': Buffer.byteLength(body) } : {}) },
        signal,
        lookup,
        agent: false,
        ...(url.protocol === 'https:' ? { servername: url.hostname.replace(/^\[|\]$/g, '') } : {}),
      },
      (res) =>
        resolve({
          status: res.statusCode ?? 0,
          headers: res.headers,
          body: res,
          destroy: () => res.destroy(),
        }),
    );
    req.on('error', reject);
    if (body !== undefined) req.write(body);
    req.end();
  });

/** Every secret value taken out of a text. Short values would hide ordinary words. */
export function redactValues(text: string, secrets: readonly string[]): string {
  let out = text;
  for (const s of secrets) {
    if (s.length < 6) continue;
    out = out.split(s).join('[secret]');
    const encoded = encodeURIComponent(s);
    if (encoded !== s) out = out.split(encoded).join('[secret]');
    const b64 = Buffer.from(s).toString('base64');
    out = out.split(b64).join('[secret]');
  }
  return out;
}

/** A JSON value with every secret value taken out of its strings and keys. */
function redactJson(value: unknown, secrets: readonly string[]): unknown {
  if (typeof value === 'string') return redactValues(value, secrets);
  if (Array.isArray(value)) return value.map((v) => redactJson(v, secrets));
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([k, v]) => [
        redactValues(k, secrets),
        redactJson(v, secrets),
      ]),
    );
  return value;
}

/** A value at a path like `$.data.items` or `$.pages[0]`. */
export function valueAt(value: unknown, path: string): unknown {
  let cur = value;
  for (const step of path.slice(1).match(/\.[A-Za-z_][\w-]*|\[\d{1,4}\]/g) ?? []) {
    if (step.startsWith('[')) {
      const i = Number(step.slice(1, -1));
      cur = Array.isArray(cur) ? cur[i] : undefined;
    } else {
      const key = step.slice(1);
      cur =
        cur && typeof cur === 'object' && !Array.isArray(cur) && Object.hasOwn(cur, key)
          ? (cur as Record<string, unknown>)[key]
          : undefined;
    }
    if (cur === undefined) return undefined;
  }
  return cur;
}

/** `Retry-After` as seconds: a number, or an HTTP date. */
function retryAfterOf(h: string | string[] | undefined, now: number): number | undefined {
  const v = Array.isArray(h) ? h[0] : h;
  if (!v) return undefined;
  if (/^\d{1,7}$/.test(v.trim())) return Number(v.trim());
  const at = Date.parse(v);
  return Number.isNaN(at) ? undefined : Math.max(0, Math.ceil((at - now) / 1000));
}

/** The `rel="next"` URL of a `Link` header. */
function nextLinkHeader(h: string | string[] | undefined): string | undefined {
  const v = Array.isArray(h) ? h.join(',') : h;
  if (!v) return undefined;
  for (const part of v.split(/,(?=\s*<)/)) {
    const m = /<([^>]+)>\s*;(.*)/.exec(part.trim());
    if (m && /rel="?([^"]*\s)?next(\s[^"]*)?"?/i.test(m[2]!)) return m[1];
  }
  return undefined;
}

const sameOrigin = (a: URL, b: URL) => a.origin === b.origin;

/**
 * Makes the call: every page, every redirect checked by the guard, the byte cap before parsing.
 * Throws `ApiCallError` with words from your side; secrets are never in them.
 */
export async function callApi(call: ApiCall, deps: ApiDeps = {}): Promise<ApiResult> {
  const resolve = deps.resolve ?? systemResolver;
  const send = deps.send ?? nodeSender;
  const maxBytes = call.maxBytes ?? API_MAX_BYTES;
  const clean = (s: string) => redactValues(s, call.secrets).slice(0, 300);
  const started = Date.now();
  const deadline = started + call.timeoutMs;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), call.timeoutMs);
  timer.unref?.();
  if (call.signal?.aborted) controller.abort();
  else call.signal?.addEventListener('abort', () => controller.abort(), { once: true });
  const base = new URL(call.url);
  let budget = maxBytes;

  /** One page: the request, its redirects (each checked) and its body (capped). */
  async function page(
    startUrl: URL,
  ): Promise<{ status: number; headers: IncomingHttpHeaders; text: string; url: URL }> {
    let url = startUrl;
    let method = call.method;
    let body = call.body !== undefined ? JSON.stringify(call.body) : undefined;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      let pinned: PinnedAddress;
      try {
        ({ pinned } = await guardUrl(url, resolve));
      } catch (error) {
        const why = error instanceof NetGuardError ? error.message : String(error);
        throw new ApiCallError(
          hop ? `${call.name} redirected somewhere Strukt doesn't go. ${why}` : why,
          'refused',
        );
      }
      // A secret header goes only to the address you confirmed, never to another host.
      const headers: Record<string, string> = {
        accept: 'application/json, */*;q=0.5',
        'user-agent': 'Strukt',
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...call.headers,
      };
      let res: ApiResponse;
      try {
        res = await send({
          url,
          pinned,
          method,
          headers,
          ...(body !== undefined ? { body } : {}),
          signal: controller.signal,
        });
      } catch (error) {
        if (controller.signal.aborted)
          throw new ApiCallError(
            `${call.name} didn't answer in ${Math.round(call.timeoutMs / 1000)} s.`,
            'timeout',
          );
        const e = error as { code?: string; message?: string };
        throw new ApiCallError(
          `${call.name} isn't answering: ${clean(e.code ?? e.message ?? String(error))}.`,
          'unavailable',
        );
      }
      if (res.status >= 300 && res.status < 400 && res.headers.location) {
        res.destroy?.();
        const next = new URL(String(res.headers.location), url);
        if (!sameOrigin(next, base) && call.secrets.length)
          throw new ApiCallError(
            `${call.name} redirected to ${next.host}. Strukt doesn't send your key to another host. Use the address it redirects to.`,
            'refused',
          );
        if (res.status === 303 || ((res.status === 301 || res.status === 302) && method === 'POST')) {
          method = 'GET';
          body = undefined;
        }
        url = next;
        continue;
      }
      const chunks: Buffer[] = [];
      try {
        for await (const chunk of res.body) {
          const b = typeof chunk === 'string' ? Buffer.from(chunk) : Buffer.from(chunk);
          budget -= b.length;
          if (budget < 0) {
            res.destroy?.();
            throw new ApiCallError(
              `${call.name} sent an unexpected response: more than ${Math.round(maxBytes / 1024 / 1024)} MB. Ask for less, like a shorter range or fewer pages.`,
              'answer',
            );
          }
          chunks.push(b);
        }
      } catch (error) {
        if (error instanceof ApiCallError) throw error;
        if (controller.signal.aborted)
          throw new ApiCallError(
            `${call.name} didn't answer in ${Math.round(call.timeoutMs / 1000)} s.`,
            'timeout',
          );
        throw new ApiCallError(`${call.name} isn't answering: the response broke off.`, 'unavailable');
      }
      return { status: res.status, headers: res.headers, text: Buffer.concat(chunks).toString('utf8'), url };
    }
    throw new ApiCallError(`${call.name} redirected more than ${MAX_REDIRECTS} times.`, 'answer');
  }

  const fail = (status: number, headers: IncomingHttpHeaders, text: string): never => {
    const said = clean(text.replace(/\s+/g, ' ').trim()).slice(0, 200);
    const tail = said ? ` It said: ${said}` : '';
    if (status === 401)
      throw new ApiCallError(
        `${call.name} answered 401: it turned the key down. Paste a new one in its settings.`,
        'auth',
      );
    if (status === 403)
      throw new ApiCallError(
        `${call.name} answered 403: the key can't read this. Check its access.${tail}`,
        'auth',
      );
    if (status === 429) {
      const after = retryAfterOf(headers['retry-after'], Date.now());
      throw new ApiCallError(
        `${call.name} answered 429 Too Many Requests.${after !== undefined ? ` Retry after ${after} s.` : ''}`,
        'rate_limited',
        after,
      );
    }
    if (status >= 500)
      throw new ApiCallError(
        `${call.name} answered ${status}: the service is unavailable right now.`,
        'unavailable',
      );
    throw new ApiCallError(`${call.name} answered ${status}.${tail}`, 'answer');
  };

  try {
    const first = new URL(base);
    for (const [k, v] of Object.entries(call.query)) first.searchParams.set(k, v);
    const p = call.pagination;
    let url = first;
    const items: unknown[] = [];
    let pages = 0;
    let more = false;
    let last: { status: number; text: string; contentType: string; json: unknown } | undefined;
    let pageNo = p.style === 'page' ? p.start : 0;
    if (p.style === 'page') url.searchParams.set(p.param, String(pageNo));
    for (;;) {
      if (Date.now() > deadline)
        throw new ApiCallError(
          `${call.name} didn't answer in ${Math.round(call.timeoutMs / 1000)} s.`,
          'timeout',
        );
      const res = await page(url);
      pages++;
      if (res.status < 200 || res.status >= 300) fail(res.status, res.headers, res.text);
      const contentType = String(res.headers['content-type'] ?? '');
      let json: unknown;
      try {
        json = res.text.trim() ? JSON.parse(res.text) : undefined;
      } catch {
        json = undefined;
      }
      last = { status: res.status, text: res.text, contentType, json };
      if (p.style === 'none') break;
      if (json === undefined)
        throw new ApiCallError(
          `${call.name} didn't return JSON on page ${pages}, so its pages can't be read.`,
          'answer',
        );
      const found = valueAt(json, p.items);
      const list = Array.isArray(found) ? found : found === undefined ? [] : [found];
      items.push(...list);
      let next: URL | undefined;
      if (p.style === 'next-link') {
        const link = p.next ? valueAt(json, p.next) : nextLinkHeader(res.headers.link);
        if (typeof link === 'string' && link) next = new URL(link, res.url);
      } else if (p.style === 'cursor') {
        const cursor = valueAt(json, p.cursor);
        if ((typeof cursor === 'string' && cursor) || typeof cursor === 'number') {
          next = new URL(url);
          next.searchParams.set(p.param, String(cursor));
        }
      } else if (p.style === 'page' && list.length) {
        next = new URL(url);
        next.searchParams.set(p.param, String(++pageNo));
      }
      if (!next) break;
      // A next page goes where the source does: never your key to another host.
      if (!sameOrigin(next, base))
        throw new ApiCallError(
          `${call.name}'s next page is on ${next.host}, another host. Strukt only follows pages on ${base.host}.`,
          'refused',
        );
      if (pages >= call.maxPages) {
        more = true;
        break;
      }
      url = next;
    }
    const structured =
      call.pagination.style === 'none' ? last?.json : { items, pages, ...(more ? { more } : {}) };
    const text = call.pagination.style === 'none' ? (last?.text ?? '') : JSON.stringify(structured);
    return {
      ...(structured !== undefined ? { structured: redactJson(structured, call.secrets) } : {}),
      text: redactValues(text, call.secrets).slice(0, MAX_API_TEXT),
      status: last?.status ?? 0,
      pages,
      more,
      contentType: last?.contentType ?? '',
    };
  } finally {
    clearTimeout(timer);
  }
}
