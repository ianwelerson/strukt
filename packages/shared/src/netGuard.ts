import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { StruktError } from './errors';

/**
 * The outbound guard for API sources (ADR 0028). An address you type, a next-page link and every
 * redirect pass it before Strukt connects:
 *
 * - `http:` and `https:` only, and no user name or password in the URL.
 * - The host's name is resolved here, and every address it resolves to must be public. Loopback,
 *   private, link-local (cloud metadata lives there), CGNAT, multicast, reserved and documentation
 *   ranges are refused, for IPv4 and IPv6 alike, and IPv6 forms that carry an IPv4 address
 *   (mapped, NAT64, 6to4) are checked by the address they carry.
 * - The connection then goes to the address checked here (`pinned`), never to a second lookup,
 *   so a name can't answer public first and private next (DNS rebinding).
 *
 * `localhost` APIs are refused too, for now: the owner decides whether a project's own local API
 * may be allowed after a confirm.
 */

/** Why the guard refused a URL, as people read it. */
export class NetGuardError extends StruktError {
  constructor(message: string) {
    super('INVALID_INPUT', message);
  }
}

/** What a name resolves to. Tests pass a fake; the default is the system's resolver. */
export type NetResolver = (host: string) => Promise<{ address: string; family: 4 | 6 }[]>;

export const systemResolver: NetResolver = async (host) =>
  (await lookup(host, { all: true, verbatim: true })).map((a) => ({
    address: a.address,
    family: a.family === 6 ? 6 : 4,
  }));

/** An address the guard checked, for the connection to use as is. */
export interface PinnedAddress {
  address: string;
  family: 4 | 6;
}

type Range = { start: bigint; bits: number; why: string };

const v4 = (ip: string): bigint =>
  ip.split('.').reduce((acc, part) => (acc << 8n) | BigInt(Number(part)), 0n);

/** An IPv6 address as a 128-bit number; an embedded dotted IPv4 tail is read too. */
function v6(ip: string): bigint {
  let s = ip.toLowerCase();
  const zone = s.indexOf('%');
  if (zone >= 0) s = s.slice(0, zone);
  const tail = /(\d+\.\d+\.\d+\.\d+)$/.exec(s);
  if (tail) {
    const n = v4(tail[1]!);
    s = `${s.slice(0, -tail[1]!.length)}${(n >> 16n).toString(16)}:${(n & 0xffffn).toString(16)}`;
  }
  const [head, rest] = s.includes('::') ? s.split('::') : [s, undefined];
  const a = head ? head.split(':') : [];
  const b = rest !== undefined && rest ? rest.split(':') : [];
  const groups = rest === undefined ? a : [...a, ...Array<string>(8 - a.length - b.length).fill('0'), ...b];
  return groups.reduce((acc, g) => (acc << 16n) | BigInt(parseInt(g || '0', 16)), 0n);
}

const r4 = (cidr: string, why: string): Range => {
  const [ip, bits] = cidr.split('/');
  return { start: v4(ip!), bits: Number(bits), why };
};
const r6 = (cidr: string, why: string): Range => {
  const [ip, bits] = cidr.split('/');
  return { start: v6(ip!), bits: Number(bits), why };
};

const LOOPBACK = 'a loopback address on this Mac';
const PRIVATE = 'a private network address';
const LINK_LOCAL = 'a link-local address, where cloud metadata services live';
const SHARED = 'a carrier-grade NAT address';
const RESERVED = 'a reserved address';

const V4_BLOCKED: Range[] = [
  r4('0.0.0.0/8', 'an address for this network'),
  r4('10.0.0.0/8', PRIVATE),
  r4('100.64.0.0/10', SHARED),
  r4('127.0.0.0/8', LOOPBACK),
  r4('169.254.0.0/16', LINK_LOCAL),
  r4('172.16.0.0/12', PRIVATE),
  r4('192.0.0.0/24', RESERVED),
  r4('192.0.2.0/24', 'a documentation address'),
  r4('192.88.99.0/24', RESERVED),
  r4('192.168.0.0/16', PRIVATE),
  r4('198.18.0.0/15', RESERVED),
  r4('198.51.100.0/24', 'a documentation address'),
  r4('203.0.113.0/24', 'a documentation address'),
  r4('224.0.0.0/4', 'a multicast address'),
  r4('240.0.0.0/4', RESERVED),
];

const V6_BLOCKED: Range[] = [
  r6('::/128', 'an unspecified address'),
  r6('::1/128', LOOPBACK),
  r6('100::/64', RESERVED),
  r6('2001::/32', RESERVED),
  r6('2001:db8::/32', 'a documentation address'),
  r6('fc00::/7', PRIVATE),
  r6('fe80::/10', LINK_LOCAL),
  r6('fec0::/10', PRIVATE),
  r6('ff00::/8', 'a multicast address'),
];

const inRange = (n: bigint, r: Range, size: number) => {
  const shift = BigInt(size - r.bits);
  return n >> shift === r.start >> shift;
};

/**
 * Why an address may not be reached, or null when it is public. IPv6 forms that carry an IPv4
 * address are judged by that address.
 */
export function blockedAddress(ip: string): string | null {
  const bare = ip.replace(/^\[|\]$/g, '');
  const kind = isIP(bare.split('%')[0]!);
  if (kind === 4) {
    const n = v4(bare);
    return V4_BLOCKED.find((r) => inRange(n, r, 32))?.why ?? null;
  }
  if (kind !== 6) return 'not an IP address';
  const n = v6(bare);
  const carried = (shiftBits: bigint) => {
    const inner = Number((n >> shiftBits) & 0xffffffffn);
    return [inner >>> 24, (inner >>> 16) & 255, (inner >>> 8) & 255, inner & 255].join('.');
  };
  // ::ffff:a.b.c.d (mapped) and ::a.b.c.d (compatible, deprecated): the IPv4 address inside.
  if (n >> 32n === 0xffffn || (n >> 32n === 0n && n > 1n)) return blockedAddress(carried(0n));
  // 64:ff9b::/96 (NAT64) carries one in its last 32 bits.
  if (n >> 32n === v6('64:ff9b::') >> 32n) return blockedAddress(carried(0n));
  // 2002::/16 (6to4) carries one in bits 16 to 48.
  if (n >> 112n === 0x2002n) return blockedAddress(carried(80n));
  return V6_BLOCKED.find((r) => inRange(n, r, 128))?.why ?? null;
}

/** Checks a URL's shape: http or https, a host, and no user name or password. */
export function checkUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new NetGuardError(`${raw.slice(0, 200)} isn't a web address.`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:')
    throw new NetGuardError(`Use an http or https address. ${url.protocol.replace(':', '')} isn't allowed.`);
  if (url.username || url.password)
    throw new NetGuardError(
      'Take the user name and password out of the address. Add them as Basic auth, kept in your Keychain.',
    );
  if (!url.hostname) throw new NetGuardError('The address needs a host.');
  return url;
}

const hostOf = (url: URL) => url.hostname.replace(/^\[|\]$/g, '');

/** Names that always mean this Mac or the local network, refused before any lookup. */
const LOCAL_NAME =
  /^(localhost|localhost\.localdomain|ip6-localhost|ip6-loopback)$|\.(localhost|local|internal|home\.arpa)$/i;

/**
 * Checks a URL and resolves its host: every address must be public. Returns the one address the
 * connection must use, so nothing resolves the name again.
 */
export async function guardUrl(
  raw: string | URL,
  resolve: NetResolver = systemResolver,
): Promise<{
  url: URL;
  pinned: PinnedAddress;
}> {
  const url = typeof raw === 'string' ? checkUrl(raw) : checkUrl(raw.href);
  const host = hostOf(url);
  const literal = isIP(host);
  if (literal) {
    const why = blockedAddress(host);
    if (why) throw new NetGuardError(`${url.host} is ${why}. API sources only reach public addresses.`);
    return { url, pinned: { address: host, family: literal === 6 ? 6 : 4 } };
  }
  if (LOCAL_NAME.test(host))
    throw new NetGuardError(
      `${host} is on this Mac or its local network. API sources only reach public addresses.`,
    );
  let found: { address: string; family: 4 | 6 }[];
  try {
    found = await resolve(host);
  } catch (error) {
    // A resolver that refuses on purpose (demo mode) says why itself.
    if (error instanceof NetGuardError) throw error;
    throw new NetGuardError(`${host} couldn't be found. Check the address.`);
  }
  if (!found.length) throw new NetGuardError(`${host} couldn't be found. Check the address.`);
  for (const a of found) {
    const why = blockedAddress(a.address);
    if (why)
      throw new NetGuardError(
        `${host} points to ${a.address}, ${why}. API sources only reach public addresses.`,
      );
  }
  return { url, pinned: found[0]! };
}
