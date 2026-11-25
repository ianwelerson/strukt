/** Linear OAuth with PKCE and a loopback redirect, against a fake Linear. No real network. */
import { memorySecretStore, type SecretStore } from '@strukt/providers';
import { startFakeServer, type FakeServer } from '@strukt/providers/testing';
import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import {
  authorizeUrl,
  createLinearProvider,
  createPkce,
  encodeTokens,
  LINEAR_OAUTH_SECRET,
  oauthAccessToken,
  parseTokens,
  startLoopback,
} from '../src';
import { startFakeLinear, type FakeLinear } from './fake-linear';

const CLIENT_ID = 'client_abc12345';
let linear: FakeLinear | undefined;
let auth: FakeServer | undefined;
afterEach(async () => {
  await linear?.close();
  await auth?.close();
  linear = auth = undefined;
});

/** A fake token endpoint that checks the PKCE verifier against the challenge it saw. */
async function fakeTokens(issued: { access: string; refresh?: string; expiresIn?: number }) {
  const seen = { challenge: '' };
  auth = await startFakeServer((req) => {
    const form = new URLSearchParams(String(req.body));
    if (req.path !== '/oauth/token') return { status: 404 };
    if (form.get('grant_type') === 'authorization_code') {
      const verifier = form.get('code_verifier') ?? '';
      const challenge = createHash('sha256').update(verifier).digest('base64url');
      if (
        form.get('code') !== 'good-code' ||
        challenge !== seen.challenge ||
        form.get('client_id') !== CLIENT_ID
      )
        return { status: 400, body: { error: 'invalid_grant' } };
    } else if (form.get('grant_type') === 'refresh_token') {
      if (form.get('refresh_token') !== issued.refresh)
        return { status: 400, body: { error: 'invalid_grant' } };
      return { body: { access_token: 'access-2', expires_in: 3600 } };
    }
    return {
      body: {
        access_token: issued.access,
        ...(issued.refresh ? { refresh_token: issued.refresh } : {}),
        ...(issued.expiresIn ? { expires_in: issued.expiresIn } : {}),
        token_type: 'Bearer',
      },
    };
  });
  return seen;
}

/** Plays the browser: reads the consent URL and follows the redirect with a code. */
function browser(
  seen: { challenge: string },
  answer: { code?: string; error?: string; state?: string } = {},
) {
  const opened: string[] = [];
  return {
    opened,
    openUrl: async (url: string) => {
      opened.push(url);
      const u = new URL(url);
      seen.challenge = u.searchParams.get('code_challenge') ?? '';
      const back = new URL(u.searchParams.get('redirect_uri')!);
      back.searchParams.set('state', answer.state ?? u.searchParams.get('state')!);
      if (answer.error) back.searchParams.set('error', answer.error);
      else back.searchParams.set('code', answer.code ?? 'good-code');
      void fetch(back).catch(() => {});
    },
  };
}

function provider(store: SecretStore) {
  return createLinearProvider({
    secrets: store,
    store,
    apiUrl: `${linear!.url}/graphql`,
    authorizeUrl: 'https://linear.app/oauth/authorize',
    tokenUrl: `${auth!.url}/oauth/token`,
  });
}

describe('Linear OAuth', () => {
  it('makes an S256 challenge and a consent URL with a loopback redirect', () => {
    const p = createPkce();
    expect(p.verifier).toMatch(/^[A-Za-z0-9_-]{43,128}$/);
    expect(p.challenge).toBe(createHash('sha256').update(p.verifier).digest('base64url'));
    const url = new URL(
      authorizeUrl({
        clientId: CLIENT_ID,
        redirectUri: 'http://127.0.0.1:5/callback',
        state: 's',
        challenge: 'c',
      }),
    );
    expect(url.origin + url.pathname).toBe('https://linear.app/oauth/authorize');
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      client_id: CLIENT_ID,
      response_type: 'code',
      code_challenge: 'c',
      code_challenge_method: 'S256',
      state: 's',
      scope: 'read,write',
    });
  });

  it('signs in through the browser, keeps the tokens in the store and calls Linear with them', async () => {
    linear = await startFakeLinear({ bearer: 'access-1' });
    const seen = await fakeTokens({ access: 'access-1', refresh: 'refresh-1', expiresIn: 3600 });
    const store = memorySecretStore();
    const p = provider(store);
    const b = browser(seen);
    await p.oauth!.signIn({ clientId: CLIENT_ID, openUrl: b.openUrl });
    expect(b.opened).toHaveLength(1);
    expect(new URL(new URL(b.opened[0]!).searchParams.get('redirect_uri')!).hostname).toBe('127.0.0.1');
    const kept = parseTokens(await store.get(LINEAR_OAUTH_SECRET));
    expect(kept).toMatchObject({ accessToken: 'access-1', refreshToken: 'refresh-1' });
    // The Keychain entry is one plain line.
    expect(await store.get(LINEAR_OAUTH_SECRET)).toMatch(/^v1\.[A-Za-z0-9_-]+$/);
    expect(await p.whoami()).toEqual({ name: expect.any(String) });
    await p.oauth!.signOut();
    expect(await store.get(LINEAR_OAUTH_SECRET)).toBeUndefined();
    await expect(p.whoami()).rejects.toThrow(/isn’t connected/);
  });

  it('refuses a wrong verifier or a declined consent, and keeps nothing', async () => {
    linear = await startFakeLinear();
    const seen = await fakeTokens({ access: 'a' });
    const store = memorySecretStore();
    const p = provider(store);
    await expect(
      p.oauth!.signIn({ clientId: CLIENT_ID, openUrl: browser(seen, { code: 'bad-code' }).openUrl }),
    ).rejects.toThrow(/didn't finish the sign-in: invalid_grant/);
    await expect(
      p.oauth!.signIn({ clientId: CLIENT_ID, openUrl: browser(seen, { error: 'access_denied' }).openUrl }),
    ).rejects.toThrow(/declined/);
    expect(await store.get(LINEAR_OAUTH_SECRET)).toBeUndefined();
    await expect(p.oauth!.signIn({ openUrl: async () => {} })).rejects.toThrow(/client id/);
  });

  it('ignores redirects with another state', async () => {
    const lb = await startLoopback('right', 2000);
    const wrong = await fetch(`${lb.redirectUri}?state=wrong&code=x`);
    expect(wrong.status).toBe(404);
    const ok = await fetch(`${lb.redirectUri}?state=right&code=x`);
    expect(ok.status).toBe(200);
    expect(await lb.code).toBe('x');
    await lb.close();
  });

  it('refreshes an access token that is about to expire', async () => {
    await fakeTokens({ access: 'access-1', refresh: 'refresh-1' });
    const store = memorySecretStore({
      [LINEAR_OAUTH_SECRET]: encodeTokens({ accessToken: 'old', refreshToken: 'refresh-1', expiresAt: 1000 }),
    });
    const token = await oauthAccessToken({
      secrets: store,
      store,
      clientId: CLIENT_ID,
      tokenUrl: `${auth!.url}/oauth/token`,
      now: () => 990,
    });
    expect(token).toBe('access-2');
    expect(parseTokens(await store.get(LINEAR_OAUTH_SECRET))).toMatchObject({
      accessToken: 'access-2',
      refreshToken: 'refresh-1',
    });
    // Not expiring: used as is.
    const fresh = memorySecretStore({ [LINEAR_OAUTH_SECRET]: encodeTokens({ accessToken: 'live' }) });
    expect(await oauthAccessToken({ secrets: fresh })).toBe('live');
    expect(await oauthAccessToken({ secrets: memorySecretStore() })).toBeNull();
  });

  it('keeps waiting when the browser can’t open, so the copied link still signs you in', async () => {
    linear = await startFakeLinear({ bearer: 'access-1' });
    const seen = await fakeTokens({ access: 'access-1', refresh: 'refresh-1', expiresIn: 3600 });
    const store = memorySecretStore();
    const p = provider(store);
    const b = browser(seen);
    let link = '';
    await p.oauth!.signIn({
      clientId: CLIENT_ID,
      openUrl: async () => Promise.reject(new Error('open: no window server')),
      // You copy the link and open it yourself.
      onUrl: (url) => {
        link = url;
        void b.openUrl(url);
      },
    });
    expect(link).toMatch(/^https:\/\/linear\.app\/oauth\/authorize\?/);
    expect(parseTokens(await store.get(LINEAR_OAUTH_SECRET))).toMatchObject({ accessToken: 'access-1' });
    // Without a way to show the link, a browser that can't open still ends the sign-in.
    await expect(
      p.oauth!.signIn({ clientId: CLIENT_ID, openUrl: async () => Promise.reject(new Error('no browser')) }),
    ).rejects.toThrow(/no browser/);
  });

  it('runs one refresh when several calls find the token expiring at once', async () => {
    let refreshes = 0;
    auth = await startFakeServer((req) => {
      const form = new URLSearchParams(String(req.body));
      refreshes++;
      // Linear rotates the refresh token: the old one works once.
      if (form.get('refresh_token') !== 'refresh-1') return { status: 400, body: { error: 'invalid_grant' } };
      return { body: { access_token: 'access-2', refresh_token: 'refresh-2', expires_in: 3600 } };
    });
    const store = memorySecretStore({
      [LINEAR_OAUTH_SECRET]: encodeTokens({ accessToken: 'old', refreshToken: 'refresh-1', expiresAt: 1000 }),
    });
    const ask = () =>
      oauthAccessToken({
        secrets: store,
        store,
        clientId: CLIENT_ID,
        tokenUrl: `${auth!.url}/oauth/token`,
        now: () => 990,
      });
    expect(await Promise.all([ask(), ask(), ask()])).toEqual(['access-2', 'access-2', 'access-2']);
    expect(refreshes).toBe(1);
    // A caller that read the old tokens just before uses the saved new ones, not the spent refresh token.
    expect(await ask()).toBe('access-2');
    expect(refreshes).toBe(1);
    expect(parseTokens(await store.get(LINEAR_OAUTH_SECRET))).toMatchObject({ refreshToken: 'refresh-2' });
  });
});
