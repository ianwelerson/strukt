import { mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '@strukt/db';
import { memorySecretStore } from '@strukt/providers';
import { describe, expect, it } from 'vitest';
import { fakeTrackerServer, memoryConnector } from '../src/testing';
import {
  createMcpHost,
  createFaviconResolver,
  iconLinksOf,
  ICON_MAX_BYTES,
  ICON_REFRESH_MS,
  isPlainSvg,
  isPublicHost,
  packageOf,
  siteConfig,
  sniffImage,
  type IconFetch,
  type ServerConfig,
} from '../src';

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
const ICO = new Uint8Array([0, 0, 1, 0, 1, 0, 16, 16]);

type Route = { status?: number; type?: string; body?: Uint8Array | string; location?: string };

/** A fake web: each URL answers from the table; every request is recorded. */
function web(routes: Record<string, Route>) {
  const asked: { url: string; init: RequestInit }[] = [];
  const fetch: IconFetch = async (url, init) => {
    asked.push({ url, init });
    const r = routes[url];
    if (!r) return new Response('not found', { status: 404 });
    const headers: Record<string, string> = {};
    if (r.type) headers['content-type'] = r.type;
    if (r.location) headers.location = r.location;
    const body = typeof r.body === 'string' ? new TextEncoder().encode(r.body) : r.body;
    return new Response(body ? new Blob([body as BlobPart]) : null, { status: r.status ?? 200, headers });
  };
  return { fetch, asked };
}

const remote = (url: string): ServerConfig => ({
  transport: 'http',
  url,
  headers: {},
  secretHeaders: [],
  oauth: false,
});
const stdio = (command: string, ...args: string[]): ServerConfig => ({
  transport: 'stdio',
  command,
  args,
  env: {},
  secretEnv: [],
});

const tmp = () => mkdtempSync(join(tmpdir(), 'strukt-icons-'));
const pngUrl = `data:image/png;base64,${Buffer.from(PNG).toString('base64')}`;

describe('favicon helpers', () => {
  it('finds the package a runner starts', () => {
    expect(packageOf(stdio('npx', '-y', '@scope/pkg@1.2.0', '--flag'))).toEqual({
      index: 'npm',
      name: '@scope/pkg',
    });
    expect(packageOf(stdio('npx', '-y', 'resend-mcp'))).toEqual({ index: 'npm', name: 'resend-mcp' });
    expect(packageOf(stdio('pnpm', 'dlx', 'acme-mcp@latest'))).toEqual({ index: 'npm', name: 'acme-mcp' });
    expect(packageOf(stdio('/usr/local/bin/uvx', 'acme-server==1.0'))).toEqual({
      index: 'pypi',
      name: 'acme-server',
    });
    expect(packageOf(stdio('uvx', '--from', 'acme[cli]', 'acme'))).toEqual({ index: 'pypi', name: 'acme' });
    expect(packageOf(stdio('node', 'server.js'))).toBeNull();
    expect(packageOf(remote('https://mcp.acme.dev'))).toBeNull();
  });

  it('only asks public hosts', () => {
    expect(isPublicHost('acme.dev')).toBe(true);
    for (const h of [
      'localhost',
      '127.0.0.1',
      '10.0.0.2',
      'printer.local',
      'intranet',
      'a.internal',
      '[::1]',
    ])
      expect(isPublicHost(h), h).toBe(false);
  });

  it('ranks icon links and resolves them against the page', () => {
    const html = `<head>
      <link rel="stylesheet" href="/a.css">
      <link rel="icon" href="/favicon.ico">
      <link rel="icon" type="image/png" href="/icon-32.png">
      <link href='https://cdn.acme.dev/touch.png' rel='apple-touch-icon'>
      <link rel="icon" href="http://acme.dev/insecure.png">
    </head>`;
    expect(iconLinksOf(html, 'https://acme.dev/')).toEqual([
      'https://cdn.acme.dev/touch.png',
      'https://acme.dev/icon-32.png',
      'https://acme.dev/favicon.ico',
    ]);
  });

  it('knows image bytes, whatever they are called', () => {
    expect(sniffImage(PNG)).toBe('image/png');
    expect(sniffImage(ICO)).toBe('image/x-icon');
    expect(sniffImage(new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>'))).toBe(
      'image/svg+xml',
    );
    expect(sniffImage(new TextEncoder().encode('<html><body>hi</body></html>'))).toBeNull();
  });

  it('keeps only plain SVG drawings', () => {
    expect(isPlainSvg('<svg viewBox="0 0 1 1"><path d="M0 0h1v1z" fill="url(#g)"/></svg>')).toBe(true);
    expect(isPlainSvg('<svg><script>alert(1)</script></svg>')).toBe(false);
    expect(isPlainSvg('<svg onload="x()"></svg>')).toBe(false);
    expect(isPlainSvg('<svg><image href="https://track.er/x.png"/></svg>')).toBe(false);
    expect(isPlainSvg('<svg><foreignObject><div/></foreignObject></svg>')).toBe(false);
    expect(isPlainSvg('<svg><style>@import "https://x";</style></svg>')).toBe(false);
  });
});

describe('createFaviconResolver', () => {
  it("uses a remote server's site: its icon link first", async () => {
    const { fetch, asked } = web({
      'https://mcp.acme.dev/': {
        type: 'text/html',
        body: '<link rel="icon" type="image/png" href="/i.png">',
      },
      'https://mcp.acme.dev/i.png': { type: 'image/png', body: PNG },
    });
    const icons = createFaviconResolver({ dir: tmp(), fetch });
    expect(await icons.resolve(remote('https://mcp.acme.dev/mcp'))).toBe(pngUrl);
    expect(asked.map((a) => a.url)).toEqual(['https://mcp.acme.dev/', 'https://mcp.acme.dev/i.png']);
    // Nothing but the address: no credentials, no referrer, no headers beyond Accept.
    for (const a of asked) {
      expect(a.init.credentials).toBe('omit');
      expect(a.init.referrerPolicy).toBe('no-referrer');
      expect(Object.keys(a.init.headers as Record<string, string>)).toEqual(['accept']);
    }
  });

  it("falls back to the parent site's favicon.ico", async () => {
    const { fetch } = web({ 'https://acme.dev/favicon.ico': { type: 'image/x-icon', body: ICO } });
    const icons = createFaviconResolver({ dir: tmp(), fetch });
    expect(await icons.resolve(remote('https://mcp.acme.dev/sse'))).toMatch(/^data:image\/x-icon;base64,/);
  });

  it("uses an npm package's homepage, but not a code host's", async () => {
    const { fetch, asked } = web({
      'https://registry.npmjs.org/@acme%2Fmcp/latest': {
        type: 'application/json',
        body: JSON.stringify({ homepage: 'https://acme.dev/docs/mcp' }),
      },
      'https://acme.dev/favicon.ico': { type: 'image/vnd.microsoft.icon', body: ICO },
      'https://registry.npmjs.org/plain-mcp/latest': {
        type: 'application/json',
        body: JSON.stringify({ homepage: 'https://github.com/someone/plain-mcp#readme' }),
      },
    });
    const icons = createFaviconResolver({ dir: tmp(), fetch });
    expect(await icons.resolve(stdio('npx', '-y', '@acme/mcp'))).toMatch(/^data:image\/x-icon/);
    expect(await icons.resolve(stdio('npx', '-y', 'plain-mcp'))).toBeNull();
    expect(asked.some((a) => a.url.includes('github.com'))).toBe(false);
  });

  it("follows a bridge's URL (mcp-remote) to the remote server's site", async () => {
    const { fetch } = web({ 'https://mcp.acme.dev/favicon.ico': { type: 'image/png', body: PNG } });
    const icons = createFaviconResolver({ dir: tmp(), fetch });
    expect(await icons.resolve(stdio('npx', '-y', 'mcp-remote', 'https://mcp.acme.dev/sse'))).toBe(pngUrl);
  });

  it('drops icons that are too big, not images or unsafe', async () => {
    const big = new Uint8Array(ICON_MAX_BYTES + 1);
    big.set(PNG);
    const cases: Route[] = [
      { type: 'image/png', body: big },
      { type: 'text/html', body: '<html>nope</html>' },
      { type: 'image/png', body: '<html>pretending</html>' },
      { type: 'text/html', body: PNG },
      { type: 'image/svg+xml', body: '<svg onload="steal()"></svg>' },
    ];
    for (const route of cases) {
      const { fetch } = web({ 'https://acme.dev/favicon.ico': route });
      const icons = createFaviconResolver({ dir: tmp(), fetch });
      expect(await icons.resolve(remote('https://acme.dev/mcp'))).toBeNull();
    }
  });

  it('follows redirects only to public https hosts', async () => {
    const { fetch, asked } = web({
      'https://acme.dev/favicon.ico': { status: 302, location: 'http://127.0.0.1/steal' },
    });
    const icons = createFaviconResolver({ dir: tmp(), fetch });
    expect(await icons.resolve(remote('https://acme.dev/mcp'))).toBeNull();
    expect(asked.some((a) => a.url.includes('127.0.0.1'))).toBe(false);

    const ok = web({
      'https://acme.dev/favicon.ico': { status: 301, location: 'https://cdn.acme.dev/f.png' },
      'https://cdn.acme.dev/f.png': { type: 'image/png', body: PNG },
    });
    expect(
      await createFaviconResolver({ dir: tmp(), fetch: ok.fetch }).resolve(remote('https://acme.dev/')),
    ).toBe(pngUrl);
  });

  it('never asks local servers', async () => {
    const { fetch, asked } = web({});
    const icons = createFaviconResolver({ dir: tmp(), fetch });
    expect(await icons.resolve(remote('http://localhost:3000/mcp'))).toBeNull();
    expect(await icons.resolve(stdio('node', '/Users/me/server.js'))).toBeNull();
    expect(asked).toEqual([]);
  });

  it('caches on disk, refreshes after a week and retries a miss after a day', async () => {
    const dir = tmp();
    let now = 1_000_000;
    const routes: Record<string, Route> = {
      'https://acme.dev/favicon.ico': { type: 'image/png', body: PNG },
    };
    const { fetch, asked } = web(routes);
    const icons = createFaviconResolver({ dir, fetch, now: () => now });
    const config = remote('https://acme.dev/mcp');
    expect(await icons.resolve(config)).toBe(pngUrl);
    const first = asked.length;
    expect(await icons.resolve(config)).toBe(pngUrl);
    expect(asked.length).toBe(first);
    const file = readdirSync(dir).find((f) => f.endsWith('.json'))!;
    expect(file).toBe(`${icons.keyOf(config)}.json`);
    expect(JSON.parse(readFileSync(join(dir, file), 'utf8')).icon).toBe(pngUrl);

    // A new resolver (a restarted daemon) reads the same cache.
    const again = createFaviconResolver({ dir, fetch, now: () => now });
    expect(await again.resolve(config)).toBe(pngUrl);
    expect(asked.length).toBe(first);

    // After a week it asks again; a failed refresh keeps the icon.
    delete routes['https://acme.dev/favicon.ico'];
    now += ICON_REFRESH_MS + 1;
    expect(await icons.resolve(config)).toBe(pngUrl);
    expect(asked.length).toBeGreaterThan(first);

    // A miss is remembered for a day.
    const miss = remote('https://other.dev/mcp');
    expect(await icons.resolve(miss)).toBeNull();
    const afterMiss = asked.length;
    expect(await icons.resolve(miss)).toBeNull();
    expect(asked.length).toBe(afterMiss);
    now += 24 * 60 * 60_000 + 1;
    await icons.resolve(miss);
    expect(asked.length).toBeGreaterThan(afterMiss);
  });

  it('asks once for many callers at the same time', async () => {
    const { fetch, asked } = web({ 'https://acme.dev/favicon.ico': { type: 'image/png', body: PNG } });
    const icons = createFaviconResolver({ dir: tmp(), fetch });
    const config = remote('https://acme.dev/mcp');
    await Promise.all([icons.resolve(config), icons.resolve(config), icons.resolve(config)]);
    expect(asked.filter((a) => a.url === 'https://acme.dev/favicon.ico')).toHaveLength(1);
  });

  it('fetches nothing offline or in low-bandwidth mode, using what is cached', async () => {
    const dir = tmp();
    let net = { offline: true, lowBandwidth: false };
    let now = 0;
    const { fetch, asked } = web({ 'https://acme.dev/favicon.ico': { type: 'image/png', body: PNG } });
    const icons = createFaviconResolver({ dir, fetch, now: () => now, network: () => net });
    const config = remote('https://acme.dev/mcp');
    expect(await icons.resolve(config)).toBeNull();
    net = { offline: false, lowBandwidth: true };
    expect(await icons.resolve(config)).toBeNull();
    expect(asked).toEqual([]);
    // Nothing was written, so it asks once back online.
    expect(readdirSync(dir)).toEqual([]);
    net = { offline: false, lowBandwidth: false };
    expect(await icons.resolve(config)).toBe(pngUrl);
    // Stale and offline: the old icon still shows.
    now += ICON_REFRESH_MS * 2;
    net = { offline: true, lowBandwidth: false };
    const before = asked.length;
    expect(await icons.resolve(config)).toBe(pngUrl);
    expect(asked.length).toBe(before);
  });
});

describe('MCP host icons', () => {
  it("gives a server's icon from its saved config, and none without a resolver", async () => {
    const database = openDatabase({ file: ':memory:' });
    const connector = memoryConnector({ 'acme-mcp': fakeTrackerServer({ token: 't' }) });
    const { fetch, asked } = web({
      'https://registry.npmjs.org/acme-mcp/latest': {
        type: 'application/json',
        body: JSON.stringify({ homepage: 'https://acme.dev' }),
      },
      'https://acme.dev/favicon.ico': { type: 'image/png', body: PNG },
    });
    const host = createMcpHost(database, {
      secrets: memorySecretStore(),
      connector,
      icons: createFaviconResolver({ dir: tmp(), fetch }),
    });
    const bare = createMcpHost(database, { secrets: memorySecretStore(), connector });
    try {
      const { id } = await host.add({
        displayName: 'Acme',
        source: 'manual',
        config: { transport: 'stdio', command: 'npx', args: ['-y', 'acme-mcp'] },
        confirmed: true,
      });
      expect(await host.icon(id)).toEqual({ id, icon: pngUrl });
      expect(asked.map((a) => a.url)).toContain('https://registry.npmjs.org/acme-mcp/latest');
      expect(await bare.icon(id)).toEqual({ id, icon: null });
      await expect(host.icon('nope')).rejects.toThrow();
    } finally {
      await host.close();
      await bare.close();
      database.close();
    }
  });
});

describe('icons of services not connected yet', () => {
  it('reads a website, a remote address or a package, and nothing else', () => {
    expect(siteConfig('https://acme.dev/docs')).toMatchObject({
      transport: 'http',
      url: 'https://acme.dev/',
    });
    expect(siteConfig('acme.dev')).toMatchObject({ transport: 'http', url: 'https://acme.dev/' });
    expect(siteConfig('npm:@acme/mcp')).toMatchObject({ command: 'npx', args: ['-y', '@acme/mcp'] });
    expect(siteConfig('pypi:acme-mcp')).toMatchObject({ command: 'uvx', args: ['acme-mcp'] });
    // A code host or package index is not the service, and only public https sites are asked.
    for (const bad of [
      'https://github.com/acme/mcp',
      'http://acme.dev',
      'https://localhost/',
      'https://192.168.1.2/',
      'npm:-rf',
      'npm:a b',
      'file:///etc/passwd',
      'acme',
    ])
      expect(siteConfig(bad), bad).toBeNull();
  });

  it('gives the icon through the host with the same cache, and none without a resolver', async () => {
    const database = openDatabase({ file: ':memory:' });
    const connector = memoryConnector({});
    const { fetch, asked } = web({ 'https://acme.dev/favicon.ico': { type: 'image/png', body: PNG } });
    const dir = tmp();
    const host = createMcpHost(database, {
      secrets: memorySecretStore(),
      connector,
      icons: createFaviconResolver({ dir, fetch }),
    });
    const bare = createMcpHost(database, { secrets: memorySecretStore(), connector });
    try {
      expect(await host.siteIcon('https://acme.dev')).toEqual({ site: 'https://acme.dev', icon: pngUrl });
      const before = asked.length;
      // Cached on disk: asked again, nothing is fetched.
      expect(await host.siteIcon('acme.dev')).toEqual({ site: 'acme.dev', icon: pngUrl });
      expect(asked.length).toBe(before);
      expect(readdirSync(dir).length).toBeGreaterThan(0);
      expect(await host.siteIcon('https://github.com/acme')).toEqual({
        site: 'https://github.com/acme',
        icon: null,
      });
      expect(await bare.siteIcon('https://acme.dev')).toEqual({ site: 'https://acme.dev', icon: null });
    } finally {
      await host.close();
      await bare.close();
      database.close();
    }
  });
});
