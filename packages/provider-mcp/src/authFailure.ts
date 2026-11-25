/**
 * Reads a sign-in or key failure from what the MCP SDK throws, in plain words (UF-011). The SDK's
 * OAuth client throws an `OAuthError`: a standard one (`invalid_grant`, `invalid_token`…) when
 * the server answers with an OAuth error body, and a `ServerError` whose message is
 * "HTTP 401: Invalid OAuth error response: <zod issues>. Raw body: <body>" when it answers with a
 * body of its own. Strukt keeps the status and a short code from that body
 * (`user-or-token-not-found` → "user or token not found") and never shows the rest: the body may
 * hold details about the account.
 */
import { OAuthError } from '@modelcontextprotocol/sdk/server/auth/errors.js';

export interface AuthFailure {
  /** The server turned the key, token or sign-in down (401, 403 or an OAuth refusal). */
  rejected: boolean;
  /** The HTTP status, when the error carries one. */
  status: number | null;
  /** A few words on why, from the server's error code, or null. Never the raw body. */
  reason: string | null;
}

/** OAuth error codes that mean the sign-in or token was turned down. */
const REFUSALS = new Set([
  'invalid_client',
  'invalid_grant',
  'unauthorized_client',
  'access_denied',
  'invalid_token',
  'insufficient_scope',
]);

/** A short code as words: `user-or-token-not-found` → "user or token not found". */
const words = (code: string): string | null => {
  const t = code.trim();
  if (!/^[A-Za-z][A-Za-z0-9 _.:-]{2,60}$/.test(t)) return null;
  return t
    .replace(/[_.:-]+/g, ' ')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/\s+/g, ' ')
    .toLowerCase();
};

/** The short error code in a server's own error body. Only code-like fields, never messages. */
export function codeInBody(body: string): string | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    // A body cut off mid-way: look for the code field by itself.
    const m = /"(?:errorCode|error_code|code|error)"\s*:\s*"([^"]{3,61})"/.exec(body);
    return m ? words(m[1]!) : null;
  }
  const o = (parsed && typeof parsed === 'object' ? parsed : {}) as Record<string, unknown>;
  const inner = (o.error && typeof o.error === 'object' ? o.error : {}) as Record<string, unknown>;
  for (const v of [o.errorCode, o.error_code, inner.code, o.code, o.error, inner.type])
    if (typeof v === 'string') {
      const w = words(v);
      if (w) return w;
    }
  return null;
}

const isOAuthError = (e: unknown): e is OAuthError & { errorCode?: string } =>
  e instanceof OAuthError ||
  (e instanceof Error && typeof (e as { errorCode?: unknown }).errorCode === 'string');

/** An OAuth or HTTP sign-in failure, or null when the error is something else. */
export function authFailureOf(error: unknown): AuthFailure | null {
  const e = error as { code?: unknown; message?: unknown };
  const message = typeof e?.message === 'string' ? e.message : '';
  const status = /^HTTP (\d{3}):/.exec(message)?.[1];
  const raw = /Raw body: ([\s\S]*)$/.exec(message)?.[1];
  if (isOAuthError(error)) {
    const n = status ? Number(status) : null;
    const code = error.errorCode ?? '';
    const reason = raw !== undefined ? codeInBody(raw) : code === 'server_error' ? null : words(code);
    const rejected = n === 401 || n === 403 || REFUSALS.has(code);
    return { rejected, status: n, reason };
  }
  // A transport's own error with the status on its `code` (StreamableHTTPError, SseError).
  if (typeof e?.code === 'number' && (e.code === 401 || e.code === 403))
    return { rejected: true, status: e.code, reason: null };
  return null;
}

/** "rejected the sign-in: user or token not found" → the tail after the verb, with a colon. */
export const reasonTail = (f: Pick<AuthFailure, 'reason'> | null): string =>
  f?.reason ? `: ${f.reason}` : '';

/** Takes a server's raw body out of an error message: it may hold details about the account. */
export const withoutRawBody = (message: string): string =>
  message
    .replace(/Invalid OAuth error response:[\s\S]*$/, 'the server answered with an error of its own.')
    .replace(/\s*Raw body:[\s\S]*$/, '');
