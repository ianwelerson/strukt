import { StruktError } from '@strukt/shared';
import { trackCall, type CallRecorder } from './calls';

let recorder: CallRecorder | undefined;
let network: NetworkWatch | undefined;

/**
 * Connectivity, as Travel mode sees it (D16.1). While `offline()` is true no request leaves the
 * Mac: providers fail at once with an offline error, so nothing waits on a dead connection.
 * Each request's outcome is reported back, so a dropped connection is noticed early and calls
 * that keep timing out can suggest low-bandwidth mode.
 */
export interface NetworkWatch {
  offline(): boolean;
  report(outcome: 'ok' | 'timeout' | 'unreachable'): void;
  /** Aborts at the next sleep or dropped connection: requests in flight stop at once (F-006). */
  interrupted?(): AbortSignal;
}

/** Where providers' requests check the connection first (the daemon sets it once). */
export function setNetworkWatch(next: NetworkWatch | undefined): void {
  network = next;
}

/** The error a provider call gets while you're offline. */
export function offlineError(service: string): StruktError {
  return new StruktError(
    'UNAVAILABLE',
    `You're offline, so ${service} wasn't asked. Strukt checks again when the connection is back.`,
    { details: { offline: true } },
  );
}

/**
 * Where providers' HTTP calls are recorded for Activity (the daemon sets it once). Each call is
 * named by its method and path; queries, headers and bodies are never recorded.
 */
export function setHttpCallRecorder(next: CallRecorder | undefined): void {
  recorder = next;
}

/** The fetch providers call. Tests pass one pointed at a fake server; nothing reaches the network. */
export type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

export interface JsonRequest {
  fetch?: Fetch;
  url: string;
  method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  headers?: Record<string, string>;
  body?: unknown;
  /** Named in errors: "Linear", "GitHub". */
  service: string;
  /** Gives up after this long (default 20 s). */
  timeoutMs?: number;
  /**
   * The address is on this Mac (a local model server): it is asked even while you're offline,
   * and its answer says nothing about the connection.
   */
  local?: boolean;
  /**
   * Record it in Activity as an API call (default). Off when the caller records the call itself,
   * like a model call, so it shows once.
   */
  record?: boolean;
  /**
   * The provider's own reading of a failed answer, when it knows better than the generic one
   * (GitHub's SSO header, its validation errors). Undefined falls back to the generic message.
   */
  explain?: (failure: {
    status: number;
    headers: Headers;
    detail: string | undefined;
    /** The parsed answer, when it was JSON: a GraphQL error list on a 400, say. */
    body: unknown;
  }) => StruktError | undefined;
  /**
   * Ask once more after a dropped connection or a 502, 503 or 504. Default: only for GET, since a
   * write that reached the service may have happened. Set it for a POST that only reads.
   */
  retry?: boolean;
}

/**
 * Sends a JSON request and returns the parsed answer. Failures become StruktErrors that say what
 * happened from your side. Headers (which hold tokens) never appear in errors.
 */
export async function requestJson<T>(req: JsonRequest): Promise<{ data: T; headers: Headers }> {
  if (!req.local && network?.offline()) throw offlineError(req.service);
  if (!recorder || req.record === false) return send<T>(req);
  let name = req.method ?? 'GET';
  try {
    name += ` ${new URL(req.url).pathname}`;
  } catch {
    // A relative or odd URL: the method alone.
  }
  return trackCall(recorder, { kind: 'api', service: req.service.toLowerCase(), name }, () => send<T>(req));
}

/** How long a retried request waits first. Tests shorten it. */
let retryDelayMs = 400;
/** Sets the wait before a retry (tests). Returns the previous value. */
export function setRetryDelayForTests(ms: number): number {
  const was = retryDelayMs;
  retryDelayMs = ms;
  return was;
}

/** Statuses a read is asked again for once: a proxy or the service had a moment. */
const RETRIED_STATUS = new Set([502, 503, 504]);

/** Header names that carry a key: a request with one never follows a redirect. */
const KEY_HEADER = /^(authorization|x-api-key|api-key|private-token|proxy-authorization)$/i;

/** A failure worth one more try: a dropped connection or a passing 5xx. */
class Retryable extends Error {
  constructor(readonly error: StruktError) {
    super(error.message);
  }
}

async function send<T>(req: JsonRequest): Promise<{ data: T; headers: Headers }> {
  // Only reads are asked again: a write that reached the service may have happened.
  const retries = req.retry ?? (req.method ?? 'GET') === 'GET';
  try {
    return await sendOnce<T>(req, retries);
  } catch (error) {
    if (!(error instanceof Retryable)) throw error;
    await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
    if (!req.local && network?.offline()) throw offlineError(req.service);
    try {
      return await sendOnce<T>(req, false);
    } catch (again) {
      throw again instanceof Retryable ? again.error : again;
    }
  }
}

async function sendOnce<T>(req: JsonRequest, retryable: boolean): Promise<{ data: T; headers: Headers }> {
  const fetchFn = req.fetch ?? (globalThis.fetch as Fetch);
  const cut = network?.interrupted?.();
  const report = (outcome: 'ok' | 'timeout' | 'unreachable') => {
    if (!req.local) network?.report(outcome);
  };
  const keyed = Object.keys(req.headers ?? {}).some((name) => KEY_HEADER.test(name));
  const dropped = (error: unknown) =>
    new StruktError('UNAVAILABLE', `Can't reach ${req.service}. Check your connection.`, { cause: error });
  let response: Response;
  try {
    response = await fetchFn(req.url, {
      method: req.method ?? 'GET',
      headers: {
        accept: 'application/json',
        ...(req.body === undefined ? {} : { 'content-type': 'application/json' }),
        ...req.headers,
      },
      ...(req.body === undefined ? {} : { body: JSON.stringify(req.body) }),
      // A redirect could carry the key to an address you didn't give, so a keyed request stops.
      ...(keyed ? { redirect: 'manual' as const } : {}),
      signal: cut
        ? AbortSignal.any([AbortSignal.timeout(req.timeoutMs ?? 20_000), cut])
        : AbortSignal.timeout(req.timeoutMs ?? 20_000),
    });
  } catch (error) {
    // The Mac slept or the connection dropped: the request is cut, not the service failing.
    if (cut?.aborted && cut.reason instanceof Error) throw cut.reason;
    const timedOut = error instanceof Error && error.name === 'TimeoutError';
    report(timedOut ? 'timeout' : 'unreachable');
    if (timedOut)
      throw new StruktError('UNAVAILABLE', `${req.service} didn't answer in time.`, { cause: error });
    if (retryable) throw new Retryable(dropped(error));
    throw dropped(error);
  }
  report('ok');
  if (keyed && response.status >= 300 && response.status < 400) {
    void response.body?.cancel().catch(() => {});
    throw new StruktError(
      'UNAVAILABLE',
      `${req.service} sent Strukt to another address. Strukt doesn't follow it with your key. Check the address in Settings.`,
      { details: { status: response.status } },
    );
  }
  let text: string;
  try {
    text = await response.text();
  } catch (error) {
    if (cut?.aborted && cut.reason instanceof Error) throw cut.reason;
    // The connection dropped mid-answer.
    if (retryable) throw new Retryable(dropped(error));
    throw dropped(error);
  }
  let data: unknown = undefined;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = undefined;
    }
  }
  if (!response.ok) {
    const detail = errorDetail(data);
    const { status, headers } = response;
    // A 403 that is a limit is read before the provider's own reading, which would take it for
    // a refusal (a missing scope, say) and suggest connecting again.
    const limit = rateLimitError(req.service, status, headers, detail);
    if (limit && status === 403) throw limit;
    const own = req.explain?.({ status, headers, detail, body: data });
    if (own) throw own;
    if (limit) throw limit;
    if (status === 401)
      throw new StruktError('UNAUTHORIZED', `${req.service} didn't accept the sign-in. Connect it again.`);
    if (status === 403)
      throw new StruktError('UNAUTHORIZED', `${req.service} refused: ${detail ?? 'no access'}.`);
    if (status === 404) throw new StruktError('NOT_FOUND', `${req.service} has nothing at that address.`);
    if (status >= 500) {
      const trouble = new StruktError(
        'UNAVAILABLE',
        `${req.service} is having trouble (it answered ${status}). Try again in a few minutes.`,
        { details: { status } },
      );
      if (retryable && RETRIED_STATUS.has(status)) throw new Retryable(trouble);
      throw trouble;
    }
    throw new StruktError('UNAVAILABLE', `${req.service} answered ${status}${detail ? `: ${detail}` : ''}.`);
  }
  return { data: data as T, headers: response.headers };
}

/**
 * How long a service asks to wait, from its headers: `Retry-After` (seconds or a date), else
 * `x-ratelimit-reset` (the reset time in epoch seconds). Undefined when neither says.
 */
export function retryAfterMs(headers: Pick<Headers, 'get'>, now = Date.now()): number | undefined {
  const after = headers.get('retry-after')?.trim();
  if (after) {
    if (/^\d+(\.\d+)?$/.test(after)) return Math.round(Number(after) * 1000);
    const at = Date.parse(after);
    if (Number.isFinite(at)) return Math.max(0, at - now);
  }
  const reset = headers.get('x-ratelimit-reset')?.trim();
  if (reset && /^\d+$/.test(reset)) {
    const n = Number(reset);
    // Epoch seconds. A small number is seconds from now, as some services send.
    return n > 1e9 ? Math.max(0, n * 1000 - now) : n * 1000;
  }
  return undefined;
}

/** A wait in plain words: "about 30 seconds", "about 10 minutes", "about 2 hours". */
export function waitInWords(ms: number): string {
  const s = Math.max(1, Math.round(ms / 1000));
  if (s < 90) return `about ${s} second${s === 1 ? '' : 's'}`;
  const m = Math.round(s / 60);
  if (m < 90) return `about ${m} minute${m === 1 ? '' : 's'}`;
  const h = Math.round(m / 60);
  return `about ${h} hour${h === 1 ? '' : 's'}`;
}

/**
 * A rate limit, from the status, headers and message: a 429, a 403 with nothing left
 * (`x-ratelimit-remaining: 0`), or a 403 that asks to slow down (a secondary limit: a
 * `Retry-After`, or words about a limit). Undefined for anything else, so a 403 that is a real
 * refusal still reads as one. The wait, when the service says it, is in the message and in
 * `details.retryAfterMs`.
 */
export function rateLimitError(
  service: string,
  status: number,
  headers: Pick<Headers, 'get'>,
  detail: string | undefined,
  now = Date.now(),
): StruktError | undefined {
  const wait = retryAfterMs(headers, now);
  const details = { rateLimited: true, ...(wait === undefined ? {} : { retryAfterMs: wait }) };
  if (status === 403 && headers.get('x-ratelimit-remaining') === '0')
    return new StruktError(
      'UNAVAILABLE',
      `${service}'s rate limit is used up. It resets in ${wait === undefined ? 'under an hour' : waitInWords(wait)}.`,
      { details },
    );
  const slowDown = (why: string) =>
    new StruktError(
      'UNAVAILABLE',
      `${service} is asking Strukt to slow down${why}. ${wait === undefined ? 'It tries again in a few minutes.' : `Try again in ${waitInWords(wait)}.`}`,
      { details },
    );
  if (
    status === 403 &&
    (headers.get('retry-after') !== null ||
      /secondary rate limit|abuse detection|rate limit/i.test(detail ?? ''))
  )
    return slowDown(' (a secondary rate limit)');
  if (status === 429) return slowDown('');
  return undefined;
}

/**
 * The message in an error answer: `{message}`, or the chat completions shape `{error: {message}}`
 * or `{error: "…"}`.
 */
function errorDetail(data: unknown): string | undefined {
  if (!data || typeof data !== 'object') return undefined;
  const d = data as { message?: unknown; error?: unknown };
  if (typeof d.message === 'string') return d.message;
  if (typeof d.error === 'string') return d.error;
  if (
    d.error &&
    typeof d.error === 'object' &&
    typeof (d.error as { message?: unknown }).message === 'string'
  )
    return (d.error as { message: string }).message;
  return undefined;
}
