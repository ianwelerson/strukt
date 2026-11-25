import { beforeAll, describe, expect, it } from 'vitest';
import { verifyAccess } from '../src/access.ts';
import { countKey, counts, referrerHost } from '../src/counts.ts';
import { handle } from '../src/index.ts';
import { pivot, sinceFrom } from '../src/stats.ts';
import { fakeEnv } from './fakes.ts';

const ORIGIN = 'https://downloads.strukt.app';
const V = '0.9.0-alpha.7';
const DMG = `releases/${V}/Strukt-${V}-arm64.dmg`;
const ZIP = `releases/${V}/Strukt-darwin-arm64-${V}.zip`;
const files = (version: string, arches = ['arm64', 'x64']) =>
  Object.fromEntries(
    arches.map((a) => [a, { dmg: `Strukt-${version}-${a}.dmg`, zip: `Strukt-darwin-${a}-${version}.zip` }]),
  );
const alpha = JSON.stringify({
  channel: 'alpha',
  updatedAt: 'x',
  releases: [
    { version: V, date: '2026-11-07T00:00:00Z', notes: 'new things', files: files(V) },
    { version: '0.9.0-alpha.6', date: '2026-11-01T00:00:00Z', notes: '', files: files('0.9.0-alpha.6') },
  ],
});
const objects = { 'channels/alpha.json': alpha, [DMG]: 'dmg-bytes-0123456789', [ZIP]: 'zip-bytes' };
const now = () => new Date('2026-11-07T12:00:00Z');

const req = (path: string, init: RequestInit & { country?: string } = {}) => {
  const r = new Request(`${ORIGIN}${path}`, init) as Request & { cf?: { country: string } };
  if (init.country) Object.defineProperty(r, 'cf', { value: { country: init.country } });
  return r;
};

// The owner signed in through Cloudflare Access: people's downloads are behind it until they're public.
let owner: {
  vars: Record<string, string>;
  token: string;
  fetchCerts: () => Promise<{ keys: { kid: string; kty: string }[] }>;
};
beforeAll(async () => {
  const a = await access();
  owner = {
    vars: { ACCESS_TEAM_DOMAIN: a.team, ACCESS_AUD: 'aud-1' },
    token: await a.sign(a.good),
    fetchCerts: a.fetchCerts,
  };
});
const ownerEnv = (objs: Record<string, string>) => fakeEnv(objs, owner.vars);
const oreq = (path: string, init: RequestInit & { country?: string } = {}) =>
  req(path, {
    ...init,
    headers: {
      ...(init.headers as Record<string, string> | undefined),
      'cf-access-jwt-assertion': owner.token,
    },
  });
const ownerHandle = (
  r: Request,
  env: Parameters<typeof handle>[1],
  ctx: Parameters<typeof handle>[2],
  o: { now?: () => Date } = {},
) => handle(r, env, ctx, { now, fetchCerts: owner.fetchCerts, ...o });

describe('files', () => {
  it('serves a DMG and counts it as a new download, with country and referring site', async () => {
    const { env, ctx, rows, settle } = ownerEnv(objects);
    const res = await ownerHandle(
      oreq(`/${DMG}`, { headers: { referer: 'https://www.strukt.app/?utm=x' }, country: 'BR' }),
      env,
      ctx,
      { now },
    );
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('dmg-bytes-0123456789');
    expect(res.headers.get('content-disposition')).toContain(`Strukt-${V}-arm64.dmg`);
    await settle();
    expect([...rows.values()]).toEqual([
      {
        day: '2026-11-07',
        version: V,
        arch: 'arm64',
        kind: 'download',
        country: 'BR',
        referrer: 'strukt.app',
        count: 1,
      },
    ]);
  });

  it('counts a ZIP as an update, once per download however many ranges it takes', async () => {
    const { env, ctx, rows, settle } = ownerEnv(objects);
    const first = await ownerHandle(oreq(`/${ZIP}`, { headers: { range: 'bytes=0-3' } }), env, ctx, { now });
    expect(first.status).toBe(206);
    expect(first.headers.get('content-range')).toBe('bytes 0-3/9');
    expect(await first.text()).toBe('zip-');
    const rest = await ownerHandle(oreq(`/${ZIP}`, { headers: { range: 'bytes=4-' } }), env, ctx, { now });
    expect(rest.headers.get('content-range')).toBe('bytes 4-8/9');
    await ownerHandle(oreq(`/${ZIP}`, { method: 'HEAD' }), env, ctx, { now });
    await settle();
    expect([...rows.values()]).toEqual([
      expect.objectContaining({ kind: 'update', referrer: '', country: '', count: 1 }),
    ]);
  });

  it('answers 304 for a file the client already has, without counting', async () => {
    const { env, ctx, rows, settle } = ownerEnv(objects);
    const res = await ownerHandle(
      oreq(`/${DMG}`, { headers: { 'if-none-match': `"etag-${DMG}"` } }),
      env,
      ctx,
      {
        now,
      },
    );
    expect(res.status).toBe(304);
    await settle();
    expect(rows.size).toBe(0);
  });

  it('serves nothing but release files', async () => {
    const { env, ctx, rows, settle } = ownerEnv({ ...objects, 'releases/x/notes.txt': 'x' });
    for (const p of [
      '/releases/x/notes.txt',
      '/channels/alpha.json',
      `/releases/${V}/missing-arm64.dmg`,
      '/releases/%E0%A4%A',
      '/nope',
    ])
      expect((await ownerHandle(oreq(p), env, ctx, { now })).status, p).toBe(404);
    expect((await ownerHandle(oreq(`/${DMG}`, { method: 'POST' }), env, ctx, { now })).status).toBe(405);
    await settle();
    expect(rows.size).toBe(0);
  });
});

describe('downloads before they are public', () => {
  it('ask for the Cloudflare Access sign-in, and open nothing without Access set up', async () => {
    const on = fakeEnv(objects, owner.vars);
    const opts = { now, fetchCerts: owner.fetchCerts };
    for (const p of ['/latest', '/latest.json', `/${DMG}`, `/${ZIP}`])
      expect((await handle(req(p), on.env, on.ctx, opts)).status, p).toBe(403);
    const off = fakeEnv(objects);
    for (const p of ['/latest', '/latest.json', `/${DMG}`])
      expect((await handle(req(p), off.env, off.ctx, { now })).status, p).toBe(404);
  });

  it('keep the updater open: its feed and ZIPs need no sign-in, and never a DMG', async () => {
    const { env, ctx, rows, settle } = fakeEnv(objects, owner.vars);
    const opts = { now, fetchCerts: owner.fetchCerts };
    expect((await handle(req('/updates/alpha/darwin-arm64/releases.json'), env, ctx, opts)).status).toBe(200);
    const zip = await handle(req(`/updates/files/${V}/Strukt-darwin-arm64-${V}.zip`), env, ctx, opts);
    expect(zip.status).toBe(200);
    expect(await zip.text()).toBe('zip-bytes');
    expect((await handle(req(`/updates/files/${V}/Strukt-${V}-arm64.dmg`), env, ctx, opts)).status).toBe(404);
    expect((await handle(req('/updates/files/../channels/alpha.json'), env, ctx, opts)).status).toBe(404);
    await settle();
    expect([...rows.values()]).toEqual([expect.objectContaining({ kind: 'update', count: 1 })]);
  });
});

describe('latest and feeds', () => {
  it('redirects to the newest DMG for the Mac type, falling back from stable to alpha', async () => {
    const { env, ctx } = ownerEnv(objects);
    const arm = await ownerHandle(oreq('/latest'), env, ctx);
    expect(arm.status).toBe(302);
    expect(arm.headers.get('location')).toBe(`/${DMG}`);
    const intel = await ownerHandle(oreq('/latest?mac=x64'), env, ctx);
    expect(intel.headers.get('location')).toBe(`/releases/${V}/Strukt-${V}-x64.dmg`);
    const hinted = await ownerHandle(oreq('/latest', { headers: { 'sec-ch-ua-arch': '"x86"' } }), env, ctx);
    expect(hinted.headers.get('location')).toContain('-x64.dmg');
    expect((await ownerHandle(oreq('/latest?channel=stable'), env, ctx)).status).toBe(404);
  });

  it('says there is nothing yet before the first release', async () => {
    const { env, ctx } = ownerEnv({});
    expect((await ownerHandle(oreq('/latest'), env, ctx)).status).toBe(404);
    const body = await (await ownerHandle(oreq('/latest.json'), env, ctx)).json();
    expect(body).toEqual({ alpha: null, stable: null });
  });

  it('lists the newest version per channel for the site', async () => {
    const { env, ctx } = ownerEnv(objects);
    const res = await ownerHandle(oreq('/latest.json'), env, ctx);
    expect(res.headers.get('access-control-allow-origin')).toBe('*');
    expect(await res.json()).toEqual({
      alpha: {
        version: V,
        date: '2026-11-07T00:00:00Z',
        files: { arm64: `${ORIGIN}/${DMG}`, x64: `${ORIGIN}/releases/${V}/Strukt-${V}-x64.dmg` },
      },
      stable: null,
    });
  });

  it('serves the update feed per channel and Mac type', async () => {
    const { env, ctx } = ownerEnv(objects);
    const feed = (await (
      await ownerHandle(oreq('/updates/alpha/darwin-arm64/releases.json'), env, ctx)
    ).json()) as {
      currentRelease: string;
      releases: { updateTo: { url: string } }[];
    };
    expect(feed.currentRelease).toBe(V);
    expect(feed.releases[0]!.updateTo.url).toBe(`${ORIGIN}/updates/files/${V}/Strukt-darwin-arm64-${V}.zip`);
    const stable = await (
      await ownerHandle(oreq('/updates/stable/darwin-x64/releases.json'), env, ctx)
    ).json();
    expect(stable).toEqual({ currentRelease: '', releases: [] });
    expect((await ownerHandle(oreq('/updates/beta/darwin-arm64/releases.json'), env, ctx)).status).toBe(404);
    expect((await ownerHandle(oreq('/updates/alpha/darwin-ppc/releases.json'), env, ctx)).status).toBe(404);
  });
});

describe('counting', () => {
  it('keeps only the referring host', () => {
    expect(referrerHost('https://news.example.com/item?id=1')).toBe('news.example.com');
    expect(referrerHost('android-app://x')).toBe('');
    expect(referrerHost('not a url')).toBe('');
    expect(referrerHost(null)).toBe('');
  });

  it('counts whole files and first ranges, not HEAD or later ranges', () => {
    expect(counts('GET', undefined)).toBe(true);
    expect(counts('GET', 0)).toBe(true);
    expect(counts('GET', 100)).toBe(false);
    expect(counts('HEAD', undefined)).toBe(false);
  });

  it('keeps no referrer for updates and ignores odd countries', () => {
    const r = new Request(`${ORIGIN}/x`, { headers: { referer: 'https://strukt.app' } });
    Object.defineProperty(r, 'cf', { value: { country: 'not-a-country' } });
    const key = countKey({ version: V, arch: 'x64', kind: 'update', name: 'z' }, r, now());
    expect(key).toEqual({
      day: '2026-11-07',
      version: V,
      arch: 'x64',
      kind: 'update',
      country: '',
      referrer: '',
    });
  });
});

// A stand-in for Cloudflare Access: a key pair, its certs, and signed tokens.
async function access() {
  const pair = (await crypto.subtle.generateKey(
    {
      name: 'RSASSA-PKCS1-v1_5',
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: 'SHA-256',
    },
    true,
    ['sign', 'verify'],
  )) as CryptoKeyPair;
  const jwk = (await crypto.subtle.exportKey('jwk', pair.publicKey)) as JsonWebKey;
  const b64 = (s: string | Uint8Array) => Buffer.from(typeof s === 'string' ? s : s).toString('base64url');
  const sign = async (payload: Record<string, unknown>, kid = 'k1') => {
    const head = b64(JSON.stringify({ alg: 'RS256', kid, typ: 'JWT' }));
    const body = b64(JSON.stringify(payload));
    const sig = await crypto.subtle.sign(
      'RSASSA-PKCS1-v1_5',
      pair.privateKey,
      new TextEncoder().encode(`${head}.${body}`),
    );
    return `${head}.${body}.${b64(new Uint8Array(sig))}`;
  };
  const fetchCerts = async () => ({
    keys: [{ ...jwk, kid: 'k1', kty: 'RSA' }] as { kid: string; kty: string }[],
  });
  const team = 'team.cloudflareaccess.com';
  const good = {
    iss: `https://${team}`,
    aud: ['aud-1'],
    email: 'owner@example.com',
    exp: now().getTime() / 1000 + 600,
  };
  return { sign, fetchCerts, team, good };
}

describe('the stats page', () => {
  it('checks the Access token: issuer, audience, expiry and signature', async () => {
    const a = await access();
    const config = { teamDomain: a.team, aud: 'aud-1', fetchCerts: a.fetchCerts, now: () => now().getTime() };
    expect(await verifyAccess(await a.sign(a.good), config)).toBe('owner@example.com');
    expect(await verifyAccess(await a.sign({ ...a.good, aud: ['other'] }), config)).toBeNull();
    expect(await verifyAccess(await a.sign({ ...a.good, iss: 'https://evil.example' }), config)).toBeNull();
    expect(await verifyAccess(await a.sign({ ...a.good, exp: 1 }), config)).toBeNull();
    expect(await verifyAccess(await a.sign(a.good, 'unknown-kid'), config)).toBeNull();
    const t = await a.sign(a.good);
    const forged = t.split('.');
    forged[1] = Buffer.from(JSON.stringify({ ...a.good, email: 'x@example.com' })).toString('base64url');
    expect(await verifyAccess(forged.join('.'), config)).toBeNull();
    expect(await verifyAccess('garbage', config)).toBeNull();
    expect(await verifyAccess(null, config)).toBeNull();
  });

  it("doesn't exist without Access set up, and refuses requests without a valid token", async () => {
    const a = await access();
    const off = fakeEnv(objects);
    expect((await handle(req('/stats'), off.env, off.ctx, { now })).status).toBe(404);
    const on = fakeEnv(objects, { ACCESS_TEAM_DOMAIN: a.team, ACCESS_AUD: 'aud-1' });
    const opts = { now, fetchCerts: a.fetchCerts };
    expect((await handle(req('/stats'), on.env, on.ctx, opts)).status).toBe(403);
    expect(
      (
        await handle(
          req('/stats.json', { headers: { 'cf-access-authenticated-user-email': 'a@b.c' } }),
          on.env,
          on.ctx,
          opts,
        )
      ).status,
    ).toBe(403);
  });

  it('shows totals and each breakdown to the signed-in owner', async () => {
    const a = await access();
    const { env, ctx, settle } = fakeEnv(objects, { ACCESS_TEAM_DOMAIN: a.team, ACCESS_AUD: 'aud-1' });
    const signed = { now, fetchCerts: a.fetchCerts };
    const jwt = await a.sign(a.good);
    await (
      await handle(
        req(`/${DMG}`, {
          country: 'BR',
          headers: { referer: 'https://strukt.app/', 'cf-access-jwt-assertion': jwt },
        }),
        env,
        ctx,
        signed,
      )
    ).text();
    await (
      await handle(
        req(`/${DMG}`, { country: 'DE', headers: { 'cf-access-jwt-assertion': jwt } }),
        env,
        ctx,
        signed,
      )
    ).text();
    await (
      await handle(
        req(`/updates/files/${V}/Strukt-darwin-arm64-${V}.zip`, { country: 'BR' }),
        env,
        ctx,
        signed,
      )
    ).text();
    await settle();
    const opts = { now, fetchCerts: a.fetchCerts };
    const headers = { 'cf-access-jwt-assertion': await a.sign(a.good) };
    const data = (await (await handle(req('/stats.json', { headers }), env, ctx, opts)).json()) as {
      totals: unknown;
      by: Record<string, unknown>;
    };
    expect(data.totals).toEqual({ downloads: 2, updates: 1 });
    expect(data.by.country).toEqual([
      { key: 'BR', downloads: 1, updates: 1 },
      { key: 'DE', downloads: 1, updates: 0 },
    ]);
    expect(data.by.referrer).toEqual(
      expect.arrayContaining([{ key: 'strukt.app', downloads: 1, updates: 0 }]),
    );
    const page = await handle(req('/stats?days=7', { headers }), env, ctx, opts);
    expect(page.headers.get('cache-control')).toBe('private, no-store');
    const html = await page.text();
    expect(html).toContain('owner@example.com');
    expect(html).toContain('Apple silicon');
    expect(html).toContain(V);
    expect(html).not.toContain('undefined');
  });

  it('folds counts by kind and reads a day range', () => {
    expect(
      pivot([
        { k: 'a', kind: 'download', n: 2 },
        { k: 'a', kind: 'update', n: 1 },
      ]),
    ).toEqual([{ key: 'a', downloads: 2, updates: 1 }]);
    expect(sinceFrom('7', now())).toBe('2026-11-01');
    expect(sinceFrom('0', now())).toBeNull();
    expect(sinceFrom('x', now())).toBeNull();
    expect(sinceFrom(null, now())).toBeNull();
  });
});
