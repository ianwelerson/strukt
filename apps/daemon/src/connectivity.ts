import type { Probe } from '@strukt/core';
import { EnvHttpProxyAgent, fetch, type Dispatcher } from 'undici';

/**
 * How the daemon tells whether this Mac is online (D16.1): an HTTPS GET of the public page macOS
 * itself uses to spot sign-in pages. It carries no data about you. Any answer other than the
 * expected page (no network, or a Wi-Fi sign-in page) means offline. `STRUKT_CONNECTIVITY_URL`
 * points it elsewhere; `STRUKT_CONNECTIVITY=off` stops it.
 *
 * The request goes through your proxy when HTTPS_PROXY (or HTTP_PROXY, with NO_PROXY) is set,
 * as your other tools' requests do: a Mac that reaches the internet only through a proxy is
 * online.
 */
export const PROBE_URL = 'https://captive.apple.com/hotspot-detect.html';

/** The proxy settings from the environment, read once per check so a change counts. */
export const proxyDispatcher = (): Dispatcher => new EnvHttpProxyAgent();

async function get(url: string, timeoutMs: number, dispatcher: () => Dispatcher) {
  const via = dispatcher();
  try {
    return await fetch(url, {
      redirect: 'manual',
      headers: { 'cache-control': 'no-cache' },
      signal: AbortSignal.timeout(timeoutMs),
      dispatcher: via,
    }).then(async (r) => ({ status: r.status, text: await r.text() }));
  } finally {
    void via.close().catch(() => {});
  }
}

export function secureProbe(
  url: string = PROBE_URL,
  timeoutMs = 10_000,
  dispatcher: () => Dispatcher = proxyDispatcher,
): Probe {
  return async () => {
    try {
      const response = await get(url, timeoutMs, dispatcher);
      return response.status === 200 && /success/i.test(response.text);
    } catch {
      return false;
    }
  };
}

/**
 * The probe the daemon process uses: the secure request, none (`STRUKT_CONNECTIVITY=off`), or
 * always offline (`STRUKT_CONNECTIVITY=offline`, to try Travel mode on the ground).
 */
export function probeFromEnv(env: NodeJS.ProcessEnv): Probe | undefined {
  if (env.VITEST || env.STRUKT_CONNECTIVITY === 'off') return undefined;
  if (env.STRUKT_CONNECTIVITY === 'offline') return async () => false;
  return secureProbe(env.STRUKT_CONNECTIVITY_URL || PROBE_URL);
}

/**
 * The connection check with your own address (Settings › Travel), read at each check. A custom
 * address counts as online on any 2xx answer; empty keeps the default check. It goes through
 * your proxy too.
 */
export function withAddress(
  fallback: Probe,
  address: () => string,
  timeoutMs = 10_000,
  dispatcher: () => Dispatcher = proxyDispatcher,
): Probe {
  return async () => {
    let url: string;
    try {
      url = address();
    } catch {
      url = '';
    }
    if (!url) return fallback();
    try {
      const response = await get(url, timeoutMs, dispatcher);
      return response.status >= 200 && response.status < 300;
    } catch {
      return false;
    }
  };
}
