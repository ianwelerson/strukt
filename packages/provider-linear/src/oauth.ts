/**
 * Signing in to Linear with OAuth (authorization code with PKCE, RFC 7636) through a loopback
 * redirect (RFC 8252): Strukt listens on 127.0.0.1 on a free port, opens Linear's consent page
 * in your browser, and takes the code Linear sends back there. No client secret is involved;
 * you register an OAuth app in Linear and give Strukt its client id.
 *
 * Tokens go to the Keychain (a SecretStore) as one entry and nowhere else. An access token that
 * is about to expire is refreshed with its refresh token when Linear issued one.
 */
import { createHash, randomBytes } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Fetch, SecretSource, SecretStore } from '@strukt/providers';
import { StruktError } from '@strukt/shared';

/** The Keychain entry holding Linear's OAuth tokens (JSON). */
export const LINEAR_OAUTH_SECRET = 'linear.oauth';

export const LINEAR_AUTHORIZE_URL = 'https://linear.app/oauth/authorize';
export const LINEAR_TOKEN_URL = 'https://api.linear.app/oauth/token';
/** What Strukt asks for: read issues, and write comments and status moves. */
export const LINEAR_SCOPES = ['read', 'write'] as const;
/** How long to wait for you in the browser. */
export const SIGN_IN_TIMEOUT_MS = 5 * 60_000;

export interface LinearTokens {
  accessToken: string;
  refreshToken?: string;
  /** When the access token stops working (ms since epoch); none means it doesn't expire. */
  expiresAt?: number;
}

export interface Pkce {
  verifier: string;
  challenge: string;
}

const base64url = (b: Buffer) => b.toString('base64url');

/** A fresh PKCE pair: a random verifier and its S256 challenge. */
export function createPkce(): Pkce {
  const verifier = base64url(randomBytes(48));
  return { verifier, challenge: base64url(createHash('sha256').update(verifier).digest()) };
}

export function authorizeUrl(input: {
  clientId: string;
  redirectUri: string;
  state: string;
  challenge: string;
  scopes?: readonly string[];
  authorizeUrl?: string;
}): string {
  const url = new URL(input.authorizeUrl ?? LINEAR_AUTHORIZE_URL);
  url.searchParams.set('client_id', input.clientId);
  url.searchParams.set('redirect_uri', input.redirectUri);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('scope', (input.scopes ?? LINEAR_SCOPES).join(','));
  url.searchParams.set('state', input.state);
  url.searchParams.set('code_challenge', input.challenge);
  url.searchParams.set('code_challenge_method', 'S256');
  url.searchParams.set('prompt', 'consent');
  return url.toString();
}

/**
 * How tokens are kept: one Keychain entry, `v1.` and the JSON in base64url, so the Keychain
 * entry holds one plain line.
 */
export const encodeTokens = (t: LinearTokens): string =>
  `v1.${Buffer.from(JSON.stringify(t)).toString('base64url')}`;

/** Parses what's kept in the Keychain; null when it isn't Linear's tokens. */
export function parseTokens(raw: string | undefined): LinearTokens | null {
  if (!raw?.startsWith('v1.')) return null;
  try {
    const t = JSON.parse(Buffer.from(raw.slice(3), 'base64url').toString('utf8')) as Partial<LinearTokens>;
    if (typeof t.accessToken !== 'string' || !t.accessToken) return null;
    return {
      accessToken: t.accessToken,
      ...(typeof t.refreshToken === 'string' && t.refreshToken ? { refreshToken: t.refreshToken } : {}),
      ...(typeof t.expiresAt === 'number' ? { expiresAt: t.expiresAt } : {}),
    };
  } catch {
    return null;
  }
}

/** Calls the token endpoint with a form body, as OAuth servers expect. */
async function tokenRequest(
  params: Record<string, string>,
  options: { tokenUrl?: string; fetch?: Fetch; now?: () => number },
): Promise<LinearTokens> {
  const fetchFn = options.fetch ?? (globalThis.fetch as Fetch);
  let response: Response;
  try {
    response = await fetchFn(options.tokenUrl ?? LINEAR_TOKEN_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      body: new URLSearchParams(params).toString(),
      signal: AbortSignal.timeout(20_000),
    });
  } catch (error) {
    throw new StruktError('UNAVAILABLE', 'Linear could not be reached to finish signing in.', {
      cause: error,
    });
  }
  const data = (await response.json().catch(() => ({}))) as {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
    error?: string;
    error_description?: string;
  };
  if (!response.ok || !data.access_token) {
    const why = data.error_description ?? data.error ?? `HTTP ${response.status}`;
    throw new StruktError(
      data.error === 'invalid_grant' ? 'UNAUTHORIZED' : 'UNAVAILABLE',
      `Linear didn't finish the sign-in: ${why}.`,
    );
  }
  const now = options.now ?? Date.now;
  return {
    accessToken: data.access_token,
    ...(data.refresh_token ? { refreshToken: data.refresh_token } : {}),
    ...(typeof data.expires_in === 'number' ? { expiresAt: now() + data.expires_in * 1000 } : {}),
  };
}

export function exchangeCode(input: {
  clientId: string;
  code: string;
  verifier: string;
  redirectUri: string;
  tokenUrl?: string;
  fetch?: Fetch;
  now?: () => number;
}): Promise<LinearTokens> {
  return tokenRequest(
    {
      grant_type: 'authorization_code',
      client_id: input.clientId,
      code: input.code,
      code_verifier: input.verifier,
      redirect_uri: input.redirectUri,
    },
    input,
  );
}

export function refreshTokens(input: {
  clientId: string;
  refreshToken: string;
  tokenUrl?: string;
  fetch?: Fetch;
  now?: () => number;
}): Promise<LinearTokens> {
  return tokenRequest(
    { grant_type: 'refresh_token', client_id: input.clientId, refresh_token: input.refreshToken },
    input,
  );
}

const PAGE = (title: string, text: string) =>
  `<!doctype html><meta charset="utf-8"><title>${title}</title>` +
  `<body style="font:15px system-ui;margin:20vh auto;max-width:420px;text-align:center">` +
  `<h1 style="font-size:18px">${title}</h1><p>${text}</p></body>`;

export interface Loopback {
  /** `http://127.0.0.1:<port>/callback` */
  redirectUri: string;
  /** The code Linear sent back with this state; rejects on a refusal or after the timeout. */
  code: Promise<string>;
  close(): Promise<void>;
}

/**
 * Listens on 127.0.0.1 for Linear's redirect. Only a request on `/callback` with the expected
 * `state` counts; anything else gets a 404 and changes nothing.
 */
export async function startLoopback(state: string, timeoutMs = SIGN_IN_TIMEOUT_MS): Promise<Loopback> {
  let settle!: { resolve: (code: string) => void; reject: (e: Error) => void };
  const code = new Promise<string>((resolve, reject) => (settle = { resolve, reject }));
  code.catch(() => {});
  const server: Server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const send = (status: number, title: string, text: string) => {
      res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
      res.end(PAGE(title, text));
    };
    if (req.method !== 'GET' || url.pathname !== '/callback' || url.searchParams.get('state') !== state)
      return send(404, 'Not found', 'This address only takes Linear’s answer to Strukt’s sign-in.');
    const error = url.searchParams.get('error');
    const got = url.searchParams.get('code');
    if (error || !got) {
      send(
        400,
        'Not signed in',
        'Linear didn’t sign you in. You can close this tab and try again in Strukt.',
      );
      settle.reject(
        new StruktError(
          'UNAUTHORIZED',
          error === 'access_denied'
            ? 'You declined the Linear sign-in.'
            : `Linear refused the sign-in (${error ?? 'no code'}).`,
        ),
      );
      return;
    }
    send(200, 'Signed in to Linear', 'You can close this tab and go back to Strukt.');
    settle.resolve(got);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const timer = setTimeout(
    () => settle.reject(new StruktError('UNAUTHORIZED', 'The Linear sign-in timed out. Start it again.')),
    timeoutMs,
  );
  timer.unref?.();
  return {
    redirectUri: `http://127.0.0.1:${port}/callback`,
    code,
    close: () =>
      new Promise((resolve) => {
        clearTimeout(timer);
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

export interface SignInOptions {
  clientId: string;
  store: SecretStore;
  /** Opens the consent page in your browser (the daemon runs `open`). */
  openUrl: (url: string) => Promise<void>;
  /**
   * Gets the consent page's address first, so it can be copied. When it is given, a browser
   * that doesn't open leaves the loopback listening until you open the address yourself.
   */
  onUrl?: (url: string) => void;
  authorizeUrl?: string;
  tokenUrl?: string;
  fetch?: Fetch;
  timeoutMs?: number;
  now?: () => number;
}

/** The whole sign-in: PKCE, loopback, consent in the browser, code for tokens, Keychain. */
export async function signInWithLinear(options: SignInOptions): Promise<void> {
  const pkce = createPkce();
  const state = base64url(randomBytes(24));
  const loopback = await startLoopback(state, options.timeoutMs);
  try {
    const url = authorizeUrl({
      clientId: options.clientId,
      redirectUri: loopback.redirectUri,
      state,
      challenge: pkce.challenge,
      ...(options.authorizeUrl ? { authorizeUrl: options.authorizeUrl } : {}),
    });
    options.onUrl?.(url);
    try {
      await options.openUrl(url);
    } catch (error) {
      // No browser (or `open` failed): you open the copied link, and the loopback still waits.
      if (!options.onUrl) throw error;
    }
    const code = await loopback.code;
    const tokens = await exchangeCode({
      clientId: options.clientId,
      code,
      verifier: pkce.verifier,
      redirectUri: loopback.redirectUri,
      ...(options.tokenUrl ? { tokenUrl: options.tokenUrl } : {}),
      ...(options.fetch ? { fetch: options.fetch } : {}),
      ...(options.now ? { now: options.now } : {}),
    });
    await options.store.set(LINEAR_OAUTH_SECRET, encodeTokens(tokens));
  } finally {
    await loopback.close();
  }
}

/** Refreshes under way, one per store: callers at the same moment share it. */
const refreshing = new WeakMap<SecretStore, Promise<LinearTokens>>();

const isStale = (t: LinearTokens, now: number) => t.expiresAt !== undefined && t.expiresAt - now < 60_000;

/**
 * The access token to call Linear with: refreshed first when it expires within a minute and a
 * refresh token and a store to keep the new pair are there. Null when you signed in another way.
 *
 * Only one refresh runs at a time for a store. Linear may rotate the refresh token, so a second
 * refresh with the old one would fail and sign you out.
 */
export async function oauthAccessToken(options: {
  secrets: SecretSource;
  store?: SecretStore;
  clientId?: string;
  tokenUrl?: string;
  fetch?: Fetch;
  now?: () => number;
}): Promise<string | null> {
  const tokens = parseTokens(await options.secrets.get(LINEAR_OAUTH_SECRET));
  if (!tokens) return null;
  const now = options.now ?? Date.now;
  if (!isStale(tokens, now())) return tokens.accessToken;
  const { store, clientId } = options;
  if (!tokens.refreshToken || !store || !clientId)
    throw new StruktError(
      'UNAUTHORIZED',
      'The Linear sign-in expired. Sign in again in Settings › Connections.',
    );
  let flight = refreshing.get(store);
  if (!flight) {
    flight = (async () => {
      // A refresh that finished since the read above already saved fresh tokens: use them.
      const latest = parseTokens(await store.get(LINEAR_OAUTH_SECRET)) ?? tokens;
      if (!isStale(latest, now())) return latest;
      const refreshToken = latest.refreshToken ?? tokens.refreshToken!;
      const fresh = await refreshTokens({
        clientId,
        refreshToken,
        ...(options.tokenUrl ? { tokenUrl: options.tokenUrl } : {}),
        ...(options.fetch ? { fetch: options.fetch } : {}),
        ...(options.now ? { now: options.now } : {}),
      });
      const kept = { ...fresh, refreshToken: fresh.refreshToken ?? refreshToken };
      await store.set(LINEAR_OAUTH_SECRET, encodeTokens(kept));
      return kept;
    })().finally(() => refreshing.delete(store));
    refreshing.set(store, flight);
  }
  return (await flight).accessToken;
}
