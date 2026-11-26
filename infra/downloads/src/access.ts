/**
 * The stats page sits behind Cloudflare Access. Access signs every request it lets through with
 * a JWT in `Cf-Access-Jwt-Assertion`; the Worker checks that token itself too, so the page stays
 * closed if Access is ever off or the Worker is reached another way. Without the team domain and
 * the audience tag configured, the page doesn't exist.
 */

interface Jwk {
  kid?: string;
  kty: string;
  n?: string;
  e?: string;
  alg?: string;
}

export type FetchCerts = (url: string) => Promise<{ keys: Jwk[] }>;

const decoder = new TextDecoder();

function base64url(input: string): Uint8Array<ArrayBuffer> {
  const b64 = input
    .replace(/-/g, '+')
    .replace(/_/g, '/')
    .padEnd(Math.ceil(input.length / 4) * 4, '=');
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

const json = (part: string): Record<string, unknown> =>
  JSON.parse(decoder.decode(base64url(part))) as Record<string, unknown>;

/** The team's signing keys change rarely: kept for 10 minutes per isolate, not fetched per request. */
const certCache = new Map<string, { at: number; keys: Promise<{ keys: Jwk[] }> }>();
const CERTS_FOR_MS = 10 * 60_000;
const defaultFetchCerts: FetchCerts = (url) => {
  const hit = certCache.get(url);
  if (hit && Date.now() - hit.at < CERTS_FOR_MS) return hit.keys;
  const keys = (async () => {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`Access certs: ${res.status}`);
    return (await res.json()) as { keys: Jwk[] };
  })();
  certCache.set(url, { at: Date.now(), keys });
  keys.catch(() => certCache.delete(url));
  return keys;
};

export interface AccessConfig {
  teamDomain: string;
  aud: string;
  fetchCerts?: FetchCerts;
  now?: () => number;
}

/** The signed-in email when the token is valid for this application, else null. */
export async function verifyAccess(token: string | null, config: AccessConfig): Promise<string | null> {
  if (!token) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [h, p, s] = parts as [string, string, string];
  try {
    const header = json(h);
    const payload = json(p);
    if (header.alg !== 'RS256') return null;
    const issuer = `https://${config.teamDomain}`;
    if (payload.iss !== issuer) return null;
    const aud = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
    if (!aud.includes(config.aud)) return null;
    const now = (config.now ?? Date.now)() / 1000;
    if (typeof payload.exp !== 'number' || payload.exp < now) return null;
    if (typeof payload.nbf === 'number' && payload.nbf > now + 60) return null;

    const { keys } = await (config.fetchCerts ?? defaultFetchCerts)(`${issuer}/cdn-cgi/access/certs`);
    const jwk = keys.find((k) => k.kid === header.kid && k.kty === 'RSA');
    if (!jwk) return null;
    const key = await crypto.subtle.importKey(
      'jwk',
      { kty: 'RSA', n: jwk.n, e: jwk.e, alg: 'RS256', ext: true },
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
      false,
      ['verify'],
    );
    const ok = await crypto.subtle.verify(
      'RSASSA-PKCS1-v1_5',
      key,
      base64url(s),
      new TextEncoder().encode(`${h}.${p}`),
    );
    if (!ok) return null;
    return typeof payload.email === 'string' ? payload.email : '';
  } catch {
    return null;
  }
}
