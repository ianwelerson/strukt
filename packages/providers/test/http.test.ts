import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  rateLimitError,
  requestJson,
  retryAfterMs,
  setNetworkWatch,
  setRetryDelayForTests,
  waitInWords,
} from '../src';
import { scriptedAnswers, startFakeServer, type FakeServer } from '../src/testing';

const TOKEN = 'tok_secret_0123456789';
let server: FakeServer | undefined;
let delay = 0;
beforeAll(() => {
  delay = setRetryDelayForTests(5);
});
afterAll(() => {
  setRetryDelayForTests(delay);
});
afterEach(async () => {
  setNetworkWatch(undefined);
  await server?.close();
  server = undefined;
});

const said = (p: Promise<unknown>) =>
  p.then(
    () => 'no error',
    (e: unknown) => `${(e as { code?: string }).code}: ${(e as Error).message}`,
  );
const ask = (path: string, more: Partial<Parameters<typeof requestJson>[0]> = {}) =>
  requestJson<unknown>({
    url: `${server!.url}${path}`,
    service: 'Tracker',
    headers: { authorization: `Bearer ${TOKEN}` },
    ...more,
  });

describe('the fake server', () => {
  it('answers after a wait, with raw bodies and by script', async () => {
    const script = scriptedAnswers({
      'GET /pages': [{ body: { page: 1 } }, { body: { page: 2 } }],
    });
    server = await startFakeServer(async (req) => {
      if (req.path === '/slow') return { delayMs: 30, body: { ok: true } };
      if (req.path === '/text') return { raw: 'plain words', contentType: 'text/plain' };
      return script(req);
    });
    const started = Date.now();
    expect((await ask('/slow')).data).toEqual({ ok: true });
    expect(Date.now() - started).toBeGreaterThanOrEqual(25);
    const text = await fetch(`${server.url}/text`);
    expect(text.headers.get('content-type')).toBe('text/plain');
    expect(await text.text()).toBe('plain words');
    expect((await ask('/pages')).data).toEqual({ page: 1 });
    expect((await ask('/pages')).data).toEqual({ page: 2 });
    expect((await ask('/pages')).data).toEqual({ page: 2 });
    expect(script.served('GET /pages')).toBe(3);
    expect(await said(ask('/missing'))).toBe('NOT_FOUND: Tracker has nothing at that address.');
  });
});

describe('requests that go wrong on the way', () => {
  it('gives up on a service that never answers, and says so', async () => {
    const reports: string[] = [];
    setNetworkWatch({ offline: () => false, report: (o) => reports.push(o) });
    server = await startFakeServer(() => ({ hang: true }));
    // The deadline leaves the request time to reach the server even on a busy Mac.
    const started = Date.now();
    expect(await said(ask('/x', { timeoutMs: 1_000 }))).toBe("UNAVAILABLE: Tracker didn't answer in time.");
    expect(Date.now() - started).toBeGreaterThanOrEqual(900);
    expect(reports).toEqual(['timeout']);
    // A timed-out read is not asked again: the service may still be working on it. Waiting past
    // the give-up gives a second ask (there should be none) time to arrive.
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(server.requests).toHaveLength(1);
  }, 15_000);

  it('asks a read again once after a dropped connection', async () => {
    const script = scriptedAnswers({ 'GET /x': [{ reset: true }, { body: { ok: 1 } }] });
    server = await startFakeServer(script);
    expect((await ask('/x')).data).toEqual({ ok: 1 });
    expect(script.served('GET /x')).toBe(2);
  });

  it('says it cannot reach the service when the connection drops twice, or mid-answer', async () => {
    server = await startFakeServer(() => ({ reset: true }));
    expect(await said(ask('/x'))).toBe("UNAVAILABLE: Can't reach Tracker. Check your connection.");
    expect(server.requests).toHaveLength(2);
    await server.close();
    server = await startFakeServer(() => ({
      raw: '{"items": [1, 2',
      contentType: 'application/json',
      reset: true,
    }));
    expect(await said(ask('/x', { method: 'POST', body: {} }))).toBe(
      "UNAVAILABLE: Can't reach Tracker. Check your connection.",
    );
    // A change is never sent twice: it may have happened.
    expect(server.requests).toHaveLength(1);
  });

  it('asks a read again after a 502 page from a proxy, and shows no HTML', async () => {
    const page = '<html><body><h1>502 Bad Gateway</h1></body></html>';
    let script = scriptedAnswers({
      'GET /x': [{ status: 502, raw: page, contentType: 'text/html' }, { body: { ok: 2 } }],
    });
    server = await startFakeServer(script);
    expect((await ask('/x')).data).toEqual({ ok: 2 });
    await server.close();
    script = scriptedAnswers({ 'GET /x': [{ status: 502, raw: page, contentType: 'text/html' }] });
    server = await startFakeServer(script);
    const message = await said(ask('/x'));
    expect(message).toBe(
      'UNAVAILABLE: Tracker is having trouble (it answered 502). Try again in a few minutes.',
    );
    expect(script.served('GET /x')).toBe(2);
    await server.close();
    // A 500 is the service's own failure, and a write is never sent twice.
    script = scriptedAnswers({ 'GET /x': [{ status: 500 }], 'POST /x': [{ status: 503 }] });
    server = await startFakeServer(script);
    await said(ask('/x'));
    await said(ask('/x', { method: 'POST', body: {} }));
    expect([script.served('GET /x'), script.served('POST /x')]).toEqual([1, 1]);
  });

  it('copes with an empty 204 and with JSON cut short on a 200', async () => {
    server = await startFakeServer((req) =>
      req.path === '/empty' ? { status: 204 } : { raw: '{"a":', contentType: 'application/json' },
    );
    expect((await ask('/empty')).data).toBeUndefined();
    // The caller's own shape check names what is missing.
    expect((await ask('/cut')).data).toBeUndefined();
  });

  it('never follows a redirect with a key, and follows one without', async () => {
    const elsewhere = await startFakeServer(() => ({ body: { got: 'there' } }));
    try {
      server = await startFakeServer((req) =>
        req.path === '/moved'
          ? { status: 302, headers: { location: `${elsewhere.url}/steal` } }
          : { status: 307, headers: { location: '/moved-too' } },
      );
      expect(await said(ask('/moved'))).toBe(
        "UNAVAILABLE: Tracker sent Strukt to another address. Strukt doesn't follow it with your key. Check the address in Settings.",
      );
      expect(await said(ask('/same-host'))).toMatch(/sent Strukt to another address/);
      expect(await said(ask('/moved', { headers: { 'x-api-key': TOKEN } }))).toMatch(/another address/);
      expect(elsewhere.requests).toHaveLength(0);
      expect((await ask('/moved', { headers: {} })).data).toEqual({ got: 'there' });
    } finally {
      await elsewhere.close();
    }
  });

  it('never puts the token in an error', async () => {
    for (const answer of [
      { status: 401 },
      { status: 403, body: { message: `token ${'x'} refused` } },
      { status: 429 },
      { status: 500 },
      { reset: true },
    ]) {
      server = await startFakeServer(() => answer);
      const error = (await ask('/x').catch((e: unknown) => e)) as Error & { details?: unknown };
      expect(`${error.message} ${JSON.stringify(error.details ?? {})}`).not.toContain(TOKEN);
      await server.close();
      server = undefined;
    }
  });
});

describe('rate limits', () => {
  const now = Date.UTC(2026, 10, 23, 12, 0, 0);
  const headers = (h: Record<string, string>) => new Headers(h);

  it('reads the wait from Retry-After, as seconds or a date, then from x-ratelimit-reset', () => {
    expect(retryAfterMs(headers({ 'retry-after': '30' }), now)).toBe(30_000);
    expect(retryAfterMs(headers({ 'retry-after': new Date(now + 90_000).toUTCString() }), now)).toBe(90_000);
    expect(retryAfterMs(headers({ 'x-ratelimit-reset': String(now / 1000 + 600) }), now)).toBe(600_000);
    expect(retryAfterMs(headers({ 'x-ratelimit-reset': '20' }), now)).toBe(20_000);
    expect(retryAfterMs(headers({}), now)).toBeUndefined();
    expect(waitInWords(1_000)).toBe('about 1 second');
    expect(waitInWords(600_000)).toBe('about 10 minutes');
    expect(waitInWords(2 * 3_600_000)).toBe('about 2 hours');
  });

  it('tells a used-up limit, a secondary limit and a 429 from a refusal', () => {
    const primary = rateLimitError(
      'GitHub',
      403,
      headers({ 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(now / 1000 + 600) }),
      'API rate limit exceeded',
      now,
    );
    expect(primary?.message).toBe("GitHub's rate limit is used up. It resets in about 10 minutes.");
    expect(primary?.details).toEqual({ rateLimited: true, retryAfterMs: 600_000 });
    const secondary = rateLimitError(
      'GitHub',
      403,
      headers({ 'retry-after': '60', 'x-ratelimit-remaining': '37' }),
      'You have exceeded a secondary rate limit.',
      now,
    );
    expect(secondary).toMatchObject({
      code: 'UNAVAILABLE',
      message:
        'GitHub is asking Strukt to slow down (a secondary rate limit). Try again in about 60 seconds.',
    });
    expect(rateLimitError('GitHub', 429, headers({ 'retry-after': '30' }), undefined, now)?.message).toBe(
      'GitHub is asking Strukt to slow down. Try again in about 30 seconds.',
    );
    expect(rateLimitError('GitHub', 403, headers({}), 'Resource not accessible', now)).toBeUndefined();
  });

  it('answers a 429 with the wait it was given', async () => {
    server = await startFakeServer(() => ({ status: 429, headers: { 'retry-after': '30' } }));
    expect(await said(ask('/x'))).toBe(
      'UNAVAILABLE: Tracker is asking Strukt to slow down. Try again in about 30 seconds.',
    );
    // A limit is not asked again at once.
    expect(server.requests).toHaveLength(1);
  });
});
