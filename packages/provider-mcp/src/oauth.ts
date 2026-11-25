/**
 * OAuth for remote MCP servers (MCP authorization, 2025-11-25): authorization code with PKCE
 * through a loopback redirect, and Strukt identified by a Client ID Metadata Document (an https
 * URL that serves Strukt's client metadata) when the server supports it, else dynamic client
 * registration. The SDK does discovery, PKCE, the token exchange and refreshes; Strukt keeps
 * the client and tokens in one Keychain entry per server (`mcp.<server>.oauth`, base64url JSON)
 * and the access token alone beside it for agent sessions.
 */
import { auth, type OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js';
import type {
  OAuthClientInformationMixed,
  OAuthClientMetadata,
  OAuthTokens,
} from '@modelcontextprotocol/sdk/shared/auth.js';
import type { SecretStore } from '@strukt/providers';
import { StruktError } from '@strukt/shared';
import { randomBytes } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { oauthAccessSecret, oauthSecret } from './config';
import { authFailureOf, codeInBody, reasonTail } from './authFailure';

/**
 * A Client ID Metadata Document to identify Strukt with, when one is set up
 * (`STRUKT_MCP_CLIENT_METADATA_URL`). Left out, Strukt registers itself with each server
 * (dynamic client registration), so signing in never depends on a website.
 */
export const CLIENT_METADATA_URL: string | undefined =
  process.env.STRUKT_MCP_CLIENT_METADATA_URL || undefined;

/**
 * Strukt's Client ID Metadata Document on its website. Used only when a server turns
 * registration down and takes a document instead (Railway, for one): registering stays first.
 */
export const HOSTED_CLIENT_METADATA_URL = 'https://strukt.app/oauth/mcp-client.json';

/** Strukt's home page, shown on a server's consent page. */
export const STRUKT_HOME_PAGE = 'https://strukt.app/';

/** Strukt's logo for a server's sign-in screen (served by the website). */
export const STRUKT_LOGO_URL = 'https://strukt.app/oauth/logo.png';

const SIGN_IN_TIMEOUT_MS = 5 * 60_000;

interface Stored {
  client?: OAuthClientInformationMixed;
  tokens?: OAuthTokens;
  /** When the tokens were saved (ms), so Strukt knows when the access token runs out. */
  savedAt?: number;
}

const encode = (v: Stored) => Buffer.from(JSON.stringify(v)).toString('base64url');
function decode(text: string | undefined): Stored {
  if (!text) return {};
  try {
    const v: unknown = JSON.parse(Buffer.from(text, 'base64url').toString('utf8'));
    return v && typeof v === 'object' ? (v as Stored) : {};
  } catch {
    return {};
  }
}

export interface KeychainOAuthOptions {
  serverId: string;
  secrets: SecretStore;
  /** The loopback address during a sign-in; a fixed one otherwise (refreshes don't use it). */
  redirectUrl?: string;
  clientMetadataUrl?: string;
  /** Called with the consent page during a sign-in. Without it, a needed sign-in fails. */
  onRedirect?: (url: URL) => void | Promise<void>;
  /** The `state` the loopback expects back. */
  state?: string;
  now?: () => number;
}

/** The SDK's OAuth client for one server, its client and tokens kept in the Keychain. */
export class KeychainOAuthProvider implements OAuthClientProvider {
  private verifier = '';
  clientMetadataUrl: string | undefined;
  constructor(private readonly opts: KeychainOAuthOptions) {
    this.clientMetadataUrl = opts.clientMetadataUrl ?? CLIENT_METADATA_URL;
  }

  get redirectUrl(): string {
    return this.opts.redirectUrl ?? 'http://127.0.0.1/callback';
  }

  get clientMetadata(): OAuthClientMetadata {
    return {
      client_name: 'Strukt',
      client_uri: this.clientMetadataUrl ? new URL('/', this.clientMetadataUrl).toString() : STRUKT_HOME_PAGE,
      logo_uri: STRUKT_LOGO_URL,
      redirect_uris: [this.redirectUrl],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    };
  }

  state(): string {
    return this.opts.state ?? base64url(randomBytes(24));
  }

  private async read(): Promise<Stored> {
    return decode(await this.opts.secrets.get(oauthSecret(this.opts.serverId)));
  }
  private async write(next: Stored): Promise<void> {
    await this.opts.secrets.set(oauthSecret(this.opts.serverId), encode(next));
  }

  async clientInformation() {
    return (await this.read()).client;
  }
  async saveClientInformation(client: OAuthClientInformationMixed) {
    await this.write({ ...(await this.read()), client });
  }
  async tokens() {
    return (await this.read()).tokens;
  }
  async saveTokens(tokens: OAuthTokens) {
    await this.write({ ...(await this.read()), tokens, savedAt: (this.opts.now ?? Date.now)() });
    await this.opts.secrets.set(oauthAccessSecret(this.opts.serverId), tokens.access_token);
  }
  async redirectToAuthorization(url: URL) {
    if (!this.opts.onRedirect)
      throw new StruktError('UNAUTHORIZED', 'This server needs a sign-in. Sign in from its card.');
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && url.hostname === '127.0.0.1'))
      throw new StruktError('UNAUTHORIZED', 'The server asked for a sign-in page that is not https.');
    await this.opts.onRedirect(url);
  }
  saveCodeVerifier(v: string) {
    this.verifier = v;
  }
  codeVerifier() {
    if (!this.verifier) throw new StruktError('UNAUTHORIZED', 'The sign-in was not started here.');
    return this.verifier;
  }
  async invalidateCredentials(scope: 'all' | 'client' | 'tokens' | 'verifier' | 'discovery') {
    if (scope === 'verifier' || scope === 'discovery') {
      if (scope === 'verifier') this.verifier = '';
      return;
    }
    const current = await this.read();
    if (scope === 'all') {
      await this.opts.secrets.delete(oauthSecret(this.opts.serverId));
      await this.opts.secrets.delete(oauthAccessSecret(this.opts.serverId));
      return;
    }
    if (scope === 'client') delete current.client;
    if (scope === 'tokens') {
      delete current.tokens;
      await this.opts.secrets.delete(oauthAccessSecret(this.opts.serverId));
    }
    await this.write(current);
  }
}

const base64url = (b: Buffer) => b.toString('base64url');

const PAGE = (title: string, text: string) =>
  `<!doctype html><meta charset="utf-8"><title>${title}</title>` +
  `<body style="font:15px system-ui;margin:20vh auto;max-width:420px;text-align:center">` +
  `<h1 style="font-size:18px">${title}</h1><p>${text}</p></body>`;

export interface OAuthLoopback {
  redirectUri: string;
  code: Promise<string>;
  /**
   * Finishes the sign-in by hand with the address the browser ended on (a browser that can't
   * reach this Mac's loopback, like one on another device). Throws when it isn't this sign-in's.
   */
  finish(callbackUrl: string): void;
  /** Stops waiting: the sign-in fails at once with this reason. */
  cancel(error: Error): void;
  close(): Promise<void>;
}

/** A sign-in waiting for the browser: its consent page, and the way to finish it by hand. */
export interface PendingSignIn {
  /** The consent page to open, when the browser didn't open by itself. */
  url: string;
  /** Where the browser comes back to. */
  redirectUri: string;
  finish(callbackUrl: string): void;
  /** Stops waiting for the browser (F-004): the sign-in ends at once. */
  cancel(): void;
}

/** Listens on 127.0.0.1 for the server's redirect; only `/callback` with the right state counts. */
export async function startOAuthLoopback(
  state: string,
  name: string,
  timeoutMs = SIGN_IN_TIMEOUT_MS,
): Promise<OAuthLoopback> {
  let settle!: { resolve: (code: string) => void; reject: (e: Error) => void };
  const code = new Promise<string>((resolve, reject) => (settle = { resolve, reject }));
  code.catch(() => {});
  /** The answer at the callback address: a code, a refusal, or not this sign-in's. */
  const take = (url: URL): 'ok' | 'refused' | 'not_ours' => {
    if (url.pathname !== '/callback' || url.searchParams.get('state') !== state) return 'not_ours';
    const error = url.searchParams.get('error');
    const got = url.searchParams.get('code');
    if (error || !got) {
      settle.reject(
        new StruktError(
          'UNAUTHORIZED',
          error === 'access_denied' ? `You declined the ${name} sign-in.` : `${name} refused the sign-in.`,
        ),
      );
      return 'refused';
    }
    settle.resolve(got);
    return 'ok';
  };
  const server: Server = createServer((req, res) => {
    const send = (status: number, title: string, text: string) => {
      res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
      res.end(PAGE(title, text));
    };
    const out = req.method === 'GET' ? take(new URL(req.url ?? '/', 'http://127.0.0.1')) : 'not_ours';
    if (out === 'not_ours')
      return send(404, 'Not found', 'This address only takes the answer to Strukt’s sign-in.');
    if (out === 'refused')
      return send(400, 'Not signed in', 'You can close this tab and try again in Strukt.');
    send(200, `Signed in to ${name}`, 'You can close this tab and go back to Strukt.');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const timer = setTimeout(
    () => settle.reject(new StruktError('UNAUTHORIZED', `The ${name} sign-in timed out. Start it again.`)),
    timeoutMs,
  );
  timer.unref?.();
  const redirectUri = `http://127.0.0.1:${port}/callback`;
  return {
    redirectUri,
    code,
    finish(pasted: string) {
      let url: URL;
      try {
        url = new URL(pasted.trim());
      } catch {
        throw new StruktError('INVALID_INPUT', 'Paste the whole address the browser ended on.');
      }
      if (url.origin !== new URL(redirectUri).origin || take(url) === 'not_ours')
        throw new StruktError(
          'INVALID_INPUT',
          `That address isn't the answer to this ${name} sign-in. Paste the address the browser ended on, starting with ${redirectUri}.`,
        );
    },
    cancel(error: Error) {
      settle.reject(error);
    },
    close: () =>
      new Promise((resolve) => {
        clearTimeout(timer);
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

export interface SignInToServerOptions {
  serverId: string;
  name: string;
  url: string;
  secrets: SecretStore;
  openUrl: (url: string) => Promise<void>;
  clientMetadataUrl?: string;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
  /**
   * Called once the consent page is known, whether or not the browser opened: the window shows
   * it with Copy link, and a pasted address finishes the sign-in.
   */
  onPending?: (pending: PendingSignIn) => void;
}

/**
 * The whole sign-in for one remote server: consent in the browser, tokens to the Keychain. A
 * browser that doesn't open fails nothing: the loopback keeps listening and the consent page
 * is handed to `onPending`, to open by hand.
 */
export async function signInToServer(o: SignInToServerOptions): Promise<void> {
  const state = base64url(randomBytes(24));
  const loopback = await startOAuthLoopback(state, o.name, o.timeoutMs);
  let redirected = false;
  try {
    const provider = new KeychainOAuthProvider({
      serverId: o.serverId,
      secrets: o.secrets,
      redirectUrl: loopback.redirectUri,
      state,
      ...(o.clientMetadataUrl ? { clientMetadataUrl: o.clientMetadataUrl } : {}),
      onRedirect: async (url) => {
        redirected = true;
        // A sign-in page that answers with an error of its own (a 401 in JSON) would only show
        // that error in the browser and never come back: fail now, in plain words (F-004).
        await refusedSignInPage(url, o.name, o.fetchFn ?? fetch);
        o.onPending?.({
          url: url.toString(),
          redirectUri: loopback.redirectUri,
          finish: (u) => loopback.finish(u),
          cancel: () =>
            loopback.cancel(new StruktError('UNAUTHORIZED', `You stopped the ${o.name} sign-in.`)),
        });
        // The link is there to open by hand; the sign-in waits for it either way.
        await o.openUrl(url.toString()).catch(() => {});
      },
    });
    // A client registered during an earlier sign-in knows only that sign-in's loopback port.
    // Servers that match redirect addresses exactly turn a new one down, so register again.
    const stored = decode(await o.secrets.get(oauthSecret(o.serverId)));
    const uris = (stored.client as { redirect_uris?: unknown } | undefined)?.redirect_uris;
    if (Array.isArray(uris) && !uris.includes(loopback.redirectUri))
      await provider.invalidateCredentials('all');
    const start = () => auth(provider, { serverUrl: o.url, ...(o.fetchFn ? { fetchFn: o.fetchFn } : {}) });
    let first: Awaited<ReturnType<typeof auth>>;
    try {
      first = await start();
    } catch (error) {
      // Registering failed before any consent page: a server that turns registration down may
      // take Strukt's hosted client document instead (the SDK uses it only where supported).
      if (redirected || provider.clientMetadataUrl) throw error;
      provider.clientMetadataUrl = HOSTED_CLIENT_METADATA_URL;
      first = await start().catch((retry: unknown) => {
        throw redirected ? retry : error;
      });
    }
    if (first === 'AUTHORIZED') return;
    const code = await loopback.code;
    const done = await auth(provider, {
      serverUrl: o.url,
      authorizationCode: code,
      ...(o.fetchFn ? { fetchFn: o.fetchFn } : {}),
    });
    if (done !== 'AUTHORIZED') throw new StruktError('UNAUTHORIZED', `${o.name} didn’t sign you in.`);
  } catch (error) {
    throw signInFailure(o.name, error);
  } finally {
    await loopback.close();
  }
}

/**
 * A sign-in that failed, in plain words, with the way around it: a server that can't sign Strukt
 * in through the browser still works with a token you add as a header.
 */
export function signInFailure(name: string, error: unknown): StruktError {
  const fallback = `If ${name} gives you an API key or token, add it as an Authorization header in this server's settings instead.`;
  if (error instanceof StruktError) {
    // Yours to retry (declined, timed out, stopped): say only that.
    if (/declined|timed out|You stopped/.test(error.message)) return error;
    return new StruktError('UNAUTHORIZED', `${error.message} ${fallback}`);
  }
  // The SDK's OAuth errors, read for their status and code: never the server's raw body (UF-011).
  const auth = authFailureOf(error);
  if (auth)
    return new StruktError(
      'UNAUTHORIZED',
      auth.rejected
        ? `${name} rejected the sign-in${reasonTail(auth)}. Sign in again. ${fallback}`
        : `${name}’s sign-in answered with an error${auth.status ? ` (HTTP ${auth.status})` : ''}${reasonTail(auth)}. ${fallback}`,
    );
  const raw = error instanceof Error ? error.message : String(error);
  const why = /dynamic client registration|registration/i.test(raw)
    ? `${name} doesn’t let apps register for a sign-in.`
    : /fetch failed|ENOTFOUND|ECONNREFUSED|ETIMEDOUT|network/i.test(raw)
      ? `Couldn’t reach ${name} to sign in. Check the connection.`
      : /\b404\b|not found/i.test(raw)
        ? `${name}’s sign-in page wasn’t found.`
        : `${name} refused the sign-in.`;
  return new StruktError('UNAUTHORIZED', `${why} ${fallback}`);
}

/**
 * Looks at the sign-in page before the browser opens it. A page that answers 401 or 403 with
 * JSON is the server refusing (Better Stack's `user-or-token-not-found`), not a page to sign in
 * on: the sign-in fails now instead of waiting 5 minutes for a browser that never comes back.
 * Anything else (a page, a redirect, no answer) goes on to the browser as before.
 */
export async function refusedSignInPage(url: URL, name: string, fetchFn: typeof fetch): Promise<void> {
  let res: Response;
  try {
    res = await fetchFn(url.toString(), {
      method: 'GET',
      redirect: 'manual',
      headers: { accept: 'text/html,application/xhtml+xml' },
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    return;
  }
  const type = res.headers.get('content-type') ?? '';
  if ((res.status !== 401 && res.status !== 403) || !/json/i.test(type)) {
    await res.body?.cancel().catch(() => {});
    return;
  }
  const body = (await res.text().catch(() => '')).slice(0, 4000);
  const reason = codeInBody(body);
  throw new StruktError('UNAUTHORIZED', `${name} rejected the sign-in${reasonTail({ reason })}.`);
}

/** Refresh an access token this long before it runs out. */
export const REFRESH_AHEAD_MS = 10 * 60_000;

export interface RefreshTokensOptions {
  serverId: string;
  url: string;
  secrets: SecretStore;
  fetchFn?: typeof fetch;
  clientMetadataUrl?: string;
  now?: () => number;
  /** Refresh when the access token runs out within this long. */
  aheadMs?: number;
}

/**
 * Keeps a server's access token fresh for agent sessions, which read it from the Keychain when
 * they start: refreshes it when it runs out soon. Never opens a browser. `needs_sign_in` when
 * the server no longer takes the refresh token, so you sign in again.
 */
export async function refreshServerTokens(
  o: RefreshTokensOptions,
): Promise<'none' | 'fresh' | 'refreshed' | 'needs_sign_in'> {
  const now = o.now ?? Date.now;
  const stored = decode(await o.secrets.get(oauthSecret(o.serverId)));
  const tokens = stored.tokens;
  if (!tokens?.refresh_token) return 'none';
  // Tokens saved without a time are refreshed once, so their age is known from then on.
  if (stored.savedAt !== undefined) {
    if (tokens.expires_in === undefined) return 'fresh';
    const expiresAt = stored.savedAt + tokens.expires_in * 1000;
    if (expiresAt - (o.aheadMs ?? REFRESH_AHEAD_MS) > now()) return 'fresh';
  }
  const provider = new KeychainOAuthProvider({
    serverId: o.serverId,
    secrets: o.secrets,
    now,
    ...(o.clientMetadataUrl ? { clientMetadataUrl: o.clientMetadataUrl } : {}),
  });
  try {
    const out = await auth(provider, { serverUrl: o.url, ...(o.fetchFn ? { fetchFn: o.fetchFn } : {}) });
    return out === 'AUTHORIZED' ? 'refreshed' : 'needs_sign_in';
  } catch (error) {
    // The refresh token was turned down and a new sign-in would need the browser.
    if (error instanceof StruktError && error.code === 'UNAUTHORIZED') return 'needs_sign_in';
    throw error;
  }
}

/** The scopes a server granted at its last sign-in, as its token says. None when it says none. */
export async function grantedScopes(serverId: string, secrets: SecretStore): Promise<string[]> {
  const scope = decode(await secrets.get(oauthSecret(serverId))).tokens?.scope;
  return typeof scope === 'string' ? scope.split(/\s+/).filter(Boolean).slice(0, 50) : [];
}
