/**
 * Fetching a calendar address with limits (ADR 0076): 5 MB, 15 s, at most two redirects and only
 * to the same host, a calendar or text answer. The outbound guard checks the address and every
 * redirect, and the connection goes to the address it checked.
 */
import { request as httpRequest, type IncomingHttpHeaders } from 'node:http';
import { request as httpsRequest } from 'node:https';
import type { LookupFunction } from 'node:net';
import { guardUrl, type NetResolver, type PinnedAddress } from '@strukt/shared';

export const ICS_MAX_BYTES = 5 * 1024 * 1024;
export const ICS_TIMEOUT_MS = 15_000;
export const ICS_MAX_REDIRECTS = 2;

export interface IcsResponse {
  status: number;
  headers: IncomingHttpHeaders;
  body: AsyncIterable<Uint8Array | string>;
  destroy?: () => void;
}

export type IcsSender = (req: {
  url: URL;
  pinned: PinnedAddress;
  signal: AbortSignal;
}) => Promise<IcsResponse>;

export interface IcsFetchDeps {
  resolve?: NetResolver;
  send?: IcsSender;
  timeoutMs?: number;
  maxBytes?: number;
}

/** Why a fetch failed, in words that never include the address (it holds a private token). */
export class CalendarFetchError extends Error {
  constructor(
    message: string,
    readonly kind: 'refused' | 'unavailable' | 'timeout' | 'too_large' | 'not_calendar' | 'auth',
  ) {
    super(message);
  }
}

const nodeSender: IcsSender = ({ url, pinned, signal }) =>
  new Promise((resolve, reject) => {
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
        method: 'GET',
        headers: { accept: 'text/calendar, text/plain;q=0.5', 'user-agent': 'Strukt' },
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
    req.end();
  });

/** A calendar address as typed: webcal:// reads as https://. */
export function normalizeAddress(raw: string): string {
  const s = raw.trim();
  return s.toLowerCase().startsWith('webcal://') ? `https://${s.slice(9)}` : s;
}

/** The host of an address, for Settings and the guard. Never the path or query. */
export function addressHost(raw: string): string | undefined {
  try {
    return new URL(normalizeAddress(raw)).hostname;
  } catch {
    return undefined;
  }
}

const header = (h: IncomingHttpHeaders, name: string) => {
  const v = h[name];
  return Array.isArray(v) ? v[0] : v;
};

/** Reads a calendar address with every limit. */
export async function fetchIcs(address: string, deps: IcsFetchDeps = {}): Promise<string> {
  const send = deps.send ?? nodeSender;
  const maxBytes = deps.maxBytes ?? ICS_MAX_BYTES;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), deps.timeoutMs ?? ICS_TIMEOUT_MS);
  timer.unref?.();
  let url: URL;
  try {
    url = new URL(normalizeAddress(address));
  } catch {
    clearTimeout(timer);
    throw new CalendarFetchError('That calendar address isn’t a web address.', 'refused');
  }
  if (url.protocol !== 'https:') {
    clearTimeout(timer);
    throw new CalendarFetchError('Use an https calendar address.', 'refused');
  }
  const host = url.hostname;
  try {
    for (let hop = 0; ; hop++) {
      let pinned: PinnedAddress;
      try {
        ({ pinned } = await guardUrl(url, deps.resolve));
      } catch (error) {
        throw new CalendarFetchError(error instanceof Error ? error.message : String(error), 'refused');
      }
      let res: IcsResponse;
      try {
        res = await send({ url, pinned, signal: controller.signal });
      } catch {
        if (controller.signal.aborted)
          throw new CalendarFetchError('The calendar took longer than 15 seconds to answer.', 'timeout');
        throw new CalendarFetchError(`${host} couldn’t be reached.`, 'unavailable');
      }
      if (res.status >= 300 && res.status < 400) {
        res.destroy?.();
        const location = header(res.headers, 'location');
        if (!location)
          throw new CalendarFetchError(`${host} sent a redirect without an address.`, 'unavailable');
        if (hop >= ICS_MAX_REDIRECTS)
          throw new CalendarFetchError(`${host} redirected too many times.`, 'refused');
        const next = new URL(location, url);
        if (next.protocol !== 'https:' || next.hostname !== host)
          throw new CalendarFetchError(
            `${host} redirected to another host. Use the address it redirects to.`,
            'refused',
          );
        url = next;
        continue;
      }
      if (res.status === 401 || res.status === 403 || res.status === 404) {
        res.destroy?.();
        throw new CalendarFetchError(
          `${host} said the calendar isn’t there or isn’t shared (${res.status}). Copy its secret address again.`,
          'auth',
        );
      }
      if (res.status < 200 || res.status >= 300) {
        res.destroy?.();
        throw new CalendarFetchError(
          `${host} answered ${res.status}. Strukt tries again later.`,
          'unavailable',
        );
      }
      const type = (header(res.headers, 'content-type') ?? '').toLowerCase().split(';')[0]!.trim();
      if (type && type !== 'text/calendar' && type !== 'text/plain' && type !== 'application/octet-stream') {
        res.destroy?.();
        throw new CalendarFetchError(`${host} sent ${type}, not a calendar.`, 'not_calendar');
      }
      const declared = Number(header(res.headers, 'content-length') ?? '');
      if (Number.isFinite(declared) && declared > maxBytes) {
        res.destroy?.();
        throw new CalendarFetchError('The calendar is larger than 5 MB.', 'too_large');
      }
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of res.body) {
        const buf = typeof chunk === 'string' ? Buffer.from(chunk) : Buffer.from(chunk);
        size += buf.length;
        if (size > maxBytes) {
          res.destroy?.();
          throw new CalendarFetchError('The calendar is larger than 5 MB.', 'too_large');
        }
        chunks.push(buf);
      }
      const text = Buffer.concat(chunks).toString('utf8');
      if (!text.includes('BEGIN:VCALENDAR'))
        throw new CalendarFetchError(`${host} didn’t send a calendar.`, 'not_calendar');
      return text;
    }
  } catch (error) {
    if (error instanceof CalendarFetchError) throw error;
    if (controller.signal.aborted)
      throw new CalendarFetchError('The calendar took longer than 15 seconds to answer.', 'timeout');
    throw new CalendarFetchError(`${host} couldn’t be reached.`, 'unavailable');
  } finally {
    clearTimeout(timer);
  }
}
