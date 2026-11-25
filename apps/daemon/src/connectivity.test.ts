import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { secureProbe, withAddress } from './connectivity';

const saved = { ...process.env };
let proxy: Server | undefined;
afterEach(async () => {
  for (const k of ['HTTP_PROXY', 'HTTPS_PROXY', 'http_proxy', 'https_proxy', 'NO_PROXY', 'no_proxy'])
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  await new Promise((r) => (proxy ? proxy.close(r) : r(undefined)));
  proxy = undefined;
});

/** A proxy that answers every request itself, and remembers what it was asked for. */
async function startProxy(): Promise<{ url: string; asked: string[] }> {
  const asked: string[] = [];
  proxy = createServer((req, res) => {
    asked.push(req.url ?? '');
    res.writeHead(200, { 'content-type': 'text/html' }).end('<HTML><BODY>Success</BODY></HTML>');
  });
  await new Promise<void>((r) => proxy!.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`, asked };
}

// A host that only the proxy can reach: it doesn't resolve on its own.
const BEHIND_PROXY = 'http://captive.strukt.invalid/hotspot-detect.html';

describe('the connection check behind a proxy', () => {
  it('goes through the proxy from the environment, so a Mac online only through it is online', async () => {
    const { url, asked } = await startProxy();
    for (const k of ['NO_PROXY', 'no_proxy', 'HTTPS_PROXY', 'https_proxy', 'http_proxy'])
      delete process.env[k];
    process.env.HTTP_PROXY = url;
    expect(await secureProbe(BEHIND_PROXY, 5000)()).toBe(true);
    expect(asked).toEqual([BEHIND_PROXY]);
    // Your own check address goes through it too.
    expect(
      await withAddress(
        async () => false,
        () => BEHIND_PROXY,
        5000,
      )(),
    ).toBe(true);
  });

  it('is offline without a proxy when the host is out of reach', async () => {
    for (const k of ['HTTP_PROXY', 'HTTPS_PROXY', 'http_proxy', 'https_proxy']) delete process.env[k];
    expect(await secureProbe(BEHIND_PROXY, 5000)()).toBe(false);
  });

  it('skips the proxy for hosts in NO_PROXY', async () => {
    const { url, asked } = await startProxy();
    process.env.HTTP_PROXY = url;
    process.env.NO_PROXY = 'captive.strukt.invalid';
    expect(await secureProbe(BEHIND_PROXY, 5000)()).toBe(false);
    expect(asked).toEqual([]);
  });
});
