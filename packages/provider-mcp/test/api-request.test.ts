/**
 * API sources (ADR 0028, brief 6.1 and 6.5): every auth style, secret headers and query values
 * side by side, the guard on the first address, each redirect and each next page, the byte cap,
 * pagination caps, Retry-After, timeouts, plain failures and secrets taken out of what comes back.
 * Fake APIs only: no socket opens except the one local server that proves the pinned connection.
 */
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import {
  ApiConfig,
  apiConnection,
  createApiLimiter,
  discoverRows,
  nodeSender,
  type ApiTarget,
} from '../src/index';
import { fakeApi, fakeResolver } from '../src/testing';

const PUBLIC = '93.184.216.34';
const dns = fakeResolver({
  'api.example.com': PUBLIC,
  'cdn.example.net': '93.184.216.35',
  'evil.example.com': '127.0.0.1',
  'meta.example.com': '169.254.169.254',
});

const target = (
  config: Partial<ApiConfig> & { url: string },
  secrets: Record<string, string> = {},
): ApiTarget => ({
  transport: 'api',
  id: 'stats',
  name: 'Stats',
  config: ApiConfig.parse({ transport: 'api', ...config }),
  secrets,
});
const call = async (t: ApiTarget, api: ReturnType<typeof fakeApi>, args: Record<string, unknown> = {}) =>
  apiConnection(t, { resolve: dns, send: api.send }).callTool('fetch', args);

describe('auth styles', () => {
  const echo = fakeApi({
    '/v1/stats': (req) => ({ body: { ok: true, seen: Object.keys(req.headers).sort() } }),
  });

  it('sends a bearer token, a named header, basic auth and a query key', async () => {
    const api = fakeApi({ '/v1/stats': () => ({ body: { sent: 1 } }) });
    await call(
      target(
        { url: 'https://api.example.com/v1/stats', auth: { type: 'bearer' } },
        { Authorization: 'tok_live_123456' },
      ),
      api,
    );
    await call(
      target(
        { url: 'https://api.example.com/v1/stats', auth: { type: 'header', name: 'X-API-Key' } },
        { 'X-API-Key': 'key_abcdef123' },
      ),
      api,
    );
    await call(
      target(
        { url: 'https://api.example.com/v1/stats', auth: { type: 'header', name: 'X-Token' } },
        { 'X-Token': 'xtok_998877' },
      ),
      api,
    );
    await call(
      target(
        { url: 'https://api.example.com/v1/stats', auth: { type: 'basic', username: 'ana' } },
        { password: 'hunter22secret' },
      ),
      api,
    );
    await call(
      target(
        { url: 'https://api.example.com/v1/stats', auth: { type: 'query', name: 'api_key' } },
        { api_key: 'qk_55555555' },
      ),
      api,
    );
    const [bearer, header, xtoken, basic, query] = api.requests;
    expect(bearer!.headers.Authorization).toBe('Bearer tok_live_123456');
    expect(header!.headers['X-API-Key']).toBe('key_abcdef123');
    expect(xtoken!.headers['X-Token']).toBe('xtok_998877');
    expect(basic!.headers.Authorization).toBe(
      `Basic ${Buffer.from('ana:hunter22secret').toString('base64')}`,
    );
    expect(query!.url.searchParams.get('api_key')).toBe('qk_55555555');
    // Every request went to the address the guard checked.
    expect(api.requests.every((r) => r.address === PUBLIC)).toBe(true);
  });

  it('takes three secret values at once, with plain headers and query beside them', async () => {
    const t = target(
      {
        url: 'https://api.example.com/v1/stats?range=7d',
        auth: { type: 'bearer' },
        headers: { 'X-Team': 'web' },
        secretHeaders: ['X-Workspace-Secret'],
        query: { limit: '50' },
        secretQuery: ['signature'],
      },
      { Authorization: 'tok_aaaaaaaa', 'X-Workspace-Secret': 'ws_bbbbbbbb', signature: 'sig_cccccccc' },
    );
    const out = await call(t, echo);
    expect(out.isError).toBe(false);
    const req = echo.requests.at(-1)!;
    expect(req.headers).toMatchObject({
      Authorization: 'Bearer tok_aaaaaaaa',
      'X-Workspace-Secret': 'ws_bbbbbbbb',
      'X-Team': 'web',
    });
    expect(Object.fromEntries(req.url.searchParams)).toEqual({
      range: '7d',
      limit: '50',
      signature: 'sig_cccccccc',
    });
  });

  it('refuses a plain header or query value that looks like a secret, and one secret named twice', () => {
    expect(
      ApiConfig.safeParse({
        transport: 'api',
        url: 'https://api.example.com',
        headers: { Authorization: 'Bearer abcdefghijk' },
      }).success,
    ).toBe(false);
    expect(
      ApiConfig.safeParse({ transport: 'api', url: 'https://api.example.com', query: { api_key: 'abc' } })
        .success,
    ).toBe(false);
    expect(ApiConfig.safeParse({ transport: 'api', url: 'https://api.example.com?token=abc' }).success).toBe(
      false,
    );
    expect(
      ApiConfig.safeParse({
        transport: 'api',
        url: 'https://api.example.com',
        auth: { type: 'header', name: 'X-Key' },
        secretHeaders: ['X-Key'],
      }).success,
    ).toBe(false);
    expect(ApiConfig.safeParse({ transport: 'api', url: 'https://u:p@api.example.com' }).success).toBe(false);
    expect(ApiConfig.safeParse({ transport: 'api', url: 'ftp://api.example.com' }).success).toBe(false);
    expect(
      ApiConfig.safeParse({ transport: 'api', url: 'https://api.example.com', body: { a: 1 } }).success,
    ).toBe(false);
  });

  it('lets a call set plain query values but never a secret one', async () => {
    const t = target(
      { url: 'https://api.example.com/v1/stats', auth: { type: 'query', name: 'key' } },
      { key: 'qk_12345678' },
    );
    expect((await call(t, echo, { query: { since: '2026-11-01', limit: 10 } })).isError).toBe(false);
    expect(echo.requests.at(-1)!.url.searchParams.get('since')).toBe('2026-11-01');
    const out = await call(t, echo, { query: { key: 'mine' } });
    expect(out).toMatchObject({ isError: true, text: expect.stringMatching(/secret/) });
  });
});

describe('the guard on every hop', () => {
  it('refuses a name that resolves to a private address, before any request', async () => {
    const api = fakeApi({});
    const out = await call(target({ url: 'https://evil.example.com/x' }), api);
    expect(out).toMatchObject({ isError: true, text: expect.stringMatching(/127\.0\.0\.1, a loopback/) });
    expect(api.requests).toHaveLength(0);
    const meta = await call(target({ url: 'http://meta.example.com/latest' }), api);
    expect(meta.text).toMatch(/metadata/);
    expect(api.requests).toHaveLength(0);
  });

  it('refuses a redirect to a private address or a metadata address', async () => {
    const api = fakeApi({
      '/a': () => ({ status: 302, headers: { location: 'http://127.0.0.1:9000/admin' } }),
      '/b': () => ({ status: 301, headers: { location: 'http://169.254.169.254/latest/meta-data' } }),
      '/c': () => ({ status: 307, headers: { location: 'https://evil.example.com/x' } }),
    });
    for (const path of ['/a', '/b', '/c']) {
      const out = await call(target({ url: `https://api.example.com${path}` }), api);
      expect(out.isError).toBe(true);
      expect(out.text).toMatch(/redirected somewhere Strukt doesn't go/);
    }
    expect(api.requests.map((r) => r.url.pathname)).toEqual(['/a', '/b', '/c']);
  });

  it('follows a public redirect, but never takes a key to another host', async () => {
    const api = fakeApi({
      'api.example.com/old': () => ({ status: 301, headers: { location: 'https://cdn.example.net/new' } }),
      'cdn.example.net/new': () => ({ body: { moved: true } }),
    });
    expect((await call(target({ url: 'https://api.example.com/old' }), api)).structured).toEqual({
      moved: true,
    });
    const keyed = await call(
      target(
        { url: 'https://api.example.com/old', auth: { type: 'bearer' } },
        { Authorization: 'tok_12345678' },
      ),
      api,
    );
    expect(keyed).toMatchObject({
      isError: true,
      text: expect.stringMatching(/doesn't send your key to another host/),
    });
    expect(api.requests.filter((r) => r.url.host === 'cdn.example.net')).toHaveLength(1);
  });

  it('connects to the checked address only, never a second lookup (DNS rebinding)', async () => {
    const server = createServer((_req, res) => res.end(JSON.stringify({ host: _req.headers.host })));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const port = (server.address() as AddressInfo).port;
    try {
      // The name doesn't exist anywhere: only the pinned address can be reached.
      const res = await nodeSender({
        url: new URL(`http://nowhere.invalid:${port}/`),
        pinned: { address: '127.0.0.1', family: 4 },
        method: 'GET',
        headers: {},
        signal: new AbortController().signal,
      });
      let text = '';
      for await (const c of res.body) text += String(c);
      expect(JSON.parse(text)).toEqual({ host: `nowhere.invalid:${port}` });
    } finally {
      server.close();
    }
  });
});

describe('limits and failures', () => {
  it('stops reading at the byte cap, before parsing', async () => {
    const api = fakeApi({
      '/big': () => ({
        body: { rows: Array.from({ length: 60_000 }, (_, i) => ({ i, pad: 'x'.repeat(80) })) },
      }),
    });
    const out = await call(target({ url: 'https://api.example.com/big' }), api);
    expect(out).toMatchObject({ isError: true, text: expect.stringMatching(/more than 5 MB/) });
  });

  it('times out with its own words', async () => {
    const api = fakeApi({ '/slow': () => ({ delayMs: 3_000, body: {} }) });
    await expect(
      call(target({ url: 'https://api.example.com/slow', timeoutMs: 1_000 }), api),
    ).rejects.toThrow(/didn't answer in 1 s/);
  });

  it('says what an auth failure, a 404, a 5xx and a 429 mean, and honors Retry-After', async () => {
    const api = fakeApi({
      '/401': () => ({ status: 401, body: { error: 'bad key' } }),
      '/403': () => ({ status: 403, body: { error: 'no scope' } }),
      '/404': () => ({ status: 404, body: { error: 'nope' } }),
      '/503': () => ({ status: 503, body: 'down' }),
      '/429': () => ({ status: 429, headers: { 'Retry-After': '120' }, body: {} }),
    });
    await expect(call(target({ url: 'https://api.example.com/401' }), api)).rejects.toMatchObject({
      reason: 'needs_auth',
      message: expect.stringMatching(/401: it turned the key down/),
    });
    await expect(call(target({ url: 'https://api.example.com/403' }), api)).rejects.toMatchObject({
      reason: 'needs_auth',
      message: expect.stringMatching(/403/),
    });
    expect(await call(target({ url: 'https://api.example.com/404' }), api)).toMatchObject({
      isError: true,
      text: expect.stringMatching(/answered 404/),
    });
    await expect(call(target({ url: 'https://api.example.com/503' }), api)).rejects.toMatchObject({
      reason: 'failed',
      message: expect.stringMatching(/unavailable/),
    });
    // A 429 with Retry-After: the next call waits it out without a request.
    const limited = apiConnection(target({ url: 'https://api.example.com/429' }), {
      resolve: dns,
      send: api.send,
      limiter: createApiLimiter(),
    });
    expect((await limited.callTool('fetch', {})).text).toMatch(/429 Too Many Requests\. Retry after 120 s/);
    const before = api.requests.length;
    expect((await limited.callTool('fetch', {})).text).toMatch(/Retry after 1[12]\d s/);
    expect(api.requests.length).toBe(before);
  });

  it('keeps each source under its own cap of requests a minute', async () => {
    const api = fakeApi({ '/ok': () => ({ body: { n: 1 } }) });
    const limiter = createApiLimiter(3);
    const conn = apiConnection(target({ url: 'https://api.example.com/ok' }), {
      resolve: dns,
      send: api.send,
      limiter,
    });
    for (let i = 0; i < 3; i++) expect((await conn.callTool('fetch', {})).isError).toBe(false);
    expect((await conn.callTool('fetch', {})).text).toMatch(/cap of 3 requests a minute/);
    const other = apiConnection(
      { ...target({ url: 'https://api.example.com/ok' }), id: 'other' },
      { resolve: dns, send: api.send, limiter },
    );
    expect((await other.callTool('fetch', {})).isError).toBe(false);
  });

  it('takes the key out of an error and a body that echo it', async () => {
    const token = 'tok_echo_9f8e7d6c5b';
    const api = fakeApi({
      '/echo': (req) => ({
        body: { you_sent: req.headers.Authorization, rows: [{ n: 1, note: `key ${token}` }] },
      }),
      '/err': (req) => ({ status: 400, body: `bad header ${req.headers.Authorization}` }),
    });
    const t = (p: string) =>
      target({ url: `https://api.example.com${p}`, auth: { type: 'bearer' } }, { Authorization: token });
    const ok = await call(t('/echo'), api);
    expect(JSON.stringify(ok)).not.toContain(token);
    expect(ok.structured).toMatchObject({ you_sent: 'Bearer [secret]' });
    const bad = await call(t('/err'), api);
    expect(bad.text).toContain('[secret]');
    expect(bad.text).not.toContain(token);
  });
});

describe('pagination', () => {
  const pages = (n: number) =>
    fakeApi({
      '/items': (req) => {
        const page = Number(req.url.searchParams.get('page') ?? '1');
        return { body: { data: page <= n ? [{ id: page }] : [] } };
      },
      '/next': (req) => {
        const at = Number(req.url.searchParams.get('at') ?? '1');
        return { body: { results: [{ id: at }], next: at < n ? `/next?at=${at + 1}` : null } };
      },
      '/cursor': (req) => {
        const c = Number(req.url.searchParams.get('cursor') ?? '0');
        return { body: { items: [{ id: c }], meta: { next: c + 1 < n ? String(c + 1) : '' } } };
      },
      '/link': (req) => {
        const at = Number(req.url.searchParams.get('p') ?? '1');
        return {
          headers: (at < n
            ? { Link: `<https://api.example.com/link?p=${at + 1}>; rel="next"` }
            : {}) as Record<string, string>,
          body: [{ id: at }],
        };
      },
      '/away': () => ({ body: { results: [{ id: 1 }], next: 'https://cdn.example.net/next' } }),
    });

  it('follows next links, cursors, page numbers and Link headers up to the cap', async () => {
    let api = pages(3);
    const next = await call(
      target({
        url: 'https://api.example.com/next',
        pagination: { style: 'next-link', items: '$.results', next: '$.next' },
      }),
      api,
    );
    expect(next.structured).toEqual({ items: [{ id: 1 }, { id: 2 }, { id: 3 }], pages: 3 });
    const cursor = await call(
      target({
        url: 'https://api.example.com/cursor',
        pagination: { style: 'cursor', items: '$.items', cursor: '$.meta.next', param: 'cursor' },
      }),
      api,
    );
    expect(cursor.structured).toEqual({ items: [{ id: 0 }, { id: 1 }, { id: 2 }], pages: 3 });
    const page = await call(
      target({
        url: 'https://api.example.com/items',
        pagination: { style: 'page', items: '$.data', param: 'page', start: 1 },
      }),
      api,
    );
    expect(page.structured).toEqual({ items: [{ id: 1 }, { id: 2 }, { id: 3 }], pages: 4 });
    const link = await call(
      target({ url: 'https://api.example.com/link', pagination: { style: 'next-link', items: '$' } }),
      api,
    );
    expect(link.structured).toEqual({ items: [{ id: 1 }, { id: 2 }, { id: 3 }], pages: 3 });
    api = pages(50);
    const capped = await call(
      target({
        url: 'https://api.example.com/next',
        maxPages: 4,
        pagination: { style: 'next-link', items: '$.results', next: '$.next' },
      }),
      api,
    );
    expect(capped.structured).toMatchObject({ pages: 4, more: true });
    expect(api.requests).toHaveLength(4);
  });

  it('never follows a next page to another host', async () => {
    const out = await call(
      target({
        url: 'https://api.example.com/away',
        pagination: { style: 'next-link', items: '$.results', next: '$.next' },
      }),
      pages(2),
    );
    expect(out).toMatchObject({ isError: true, text: expect.stringMatching(/another host/) });
  });
});

describe('discovery shapes (6.2)', () => {
  it('finds the rows, their fields with path and type, and says when there is nothing to chart', () => {
    const nested = discoverRows(
      {
        meta: { total: 2 },
        data: {
          items: [
            { day: '2026-11-01', sent: 10, status: 'ok', meta: { region: 'eu' } },
            { day: '2026-11-02', sent: 12, status: 'ok', meta: { region: 'us' } },
          ],
        },
      },
      '',
    );
    expect(nested).toMatchObject({ rowsAt: '$.data.items', read: 'structured', total: 2, nothing: null });
    expect(nested.fields).toEqual(
      expect.arrayContaining([
        { path: 'day', type: 'time', rows: 2 },
        { path: 'sent', type: 'number', rows: 2 },
        expect.objectContaining({ path: 'meta.region', type: 'string' }),
      ]),
    );
    expect(nested.metrics).toEqual(['sent']);
    const underKey = discoverRows({ results: [{ id: 1, count: 3 }] }, '');
    expect(underKey).toMatchObject({ rowsAt: '$.results', total: 1, metrics: ['id', 'count'] });
    const paged = discoverRows({ items: [{ a: 1 }, { a: 2 }], pages: 2 }, '');
    expect(paged.rowsAt).toBe('$.items');
    const single = discoverRows({ delivered: 120, failed: 3 }, '');
    expect(single).toMatchObject({ rowsAt: '$', total: 1, metrics: ['delivered', 'failed'], nothing: null });
    expect(discoverRows([], '').nothing).toMatch(/empty list/);
    expect(discoverRows({ data: [] }, '').nothing).toMatch(/data is an empty list/);
    expect(discoverRows(undefined, '<html>hi</html>').nothing).toMatch(/didn't return JSON/);
    expect(discoverRows(undefined, '').nothing).toMatch(/empty body/);
    expect(discoverRows({ name: 'x' }, '').nothing).toMatch(/no numbers/);
  });
});

describe('fallback states (7.7)', () => {
  it('maps every API failure to its state, with a reason and one fix', async () => {
    const api = fakeApi({
      '/401': () => ({ status: 401, body: {} }),
      '/403': () => ({ status: 403, body: {} }),
      '/429': () => ({ status: 429, headers: { 'Retry-After': '30' }, body: {} }),
      '/503': () => ({ status: 503, body: {} }),
      '/slow': () => ({ delayMs: 2_000, body: {} }),
      '/big': () => ({ body: 'x'.repeat(6 * 1024 * 1024) }),
    });
    const messageOf = async (path: string, extra: Partial<ApiConfig> = {}) => {
      try {
        const out = await call(target({ url: `https://api.example.com${path}`, ...extra }), api);
        return out.text;
      } catch (error) {
        return (error as Error).message;
      }
    };
    const { sourceProblem } = await import('@strukt/shared');
    const kind = async (path: string, extra: Partial<ApiConfig> = {}) =>
      sourceProblem('error', await messageOf(path, extra), 'Stats');
    expect(await kind('/401')).toMatchObject({ kind: 'invalid_credentials', fixLabel: 'Replace the key' });
    expect(await kind('/403')).toMatchObject({ kind: 'permission_missing' });
    expect(await kind('/429')).toMatchObject({ kind: 'rate_limited', fix: 'wait' });
    expect(await kind('/503')).toMatchObject({ kind: 'unavailable', fixLabel: 'Try again' });
    expect(await kind('/slow', { timeoutMs: 1_000 })).toMatchObject({ kind: 'timeout' });
    expect(await kind('/big')).toMatchObject({ kind: 'invalid_response', fix: 'change' });
    // Not set up on this Mac: the clone and restore words.
    expect(sourceProblem('needs_server', null, 'Stats')).toMatchObject({
      reason: 'Connect Stats to view this dashboard.',
      fixLabel: 'Connect Stats',
    });
  });
});
