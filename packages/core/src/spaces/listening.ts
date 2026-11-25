import { PORT_BLOCK } from './ports';

/**
 * What a space really listens on (D34.1): the addresses its dev server printed, and the TCP
 * ports its processes hold open. The pure half lives here; the daemon reads the output and the
 * open sockets and hands them in.
 */

/** A local address a dev server printed (`Local: http://localhost:5173/`). */
export interface PrintedUrl {
  /** As you would open it: `0.0.0.0` and `[::]` read as `localhost`. */
  url: string;
  /** Its port, or null when it has none (port 80 or 443). */
  port: number | null;
  /** Where it was printed: the space's Run command or one of its terminals. */
  source: 'run' | 'terminal';
  /** Something in the space listens on its port right now. */
  live: boolean;
}

/** A TCP port one of the space's processes listens on. */
export interface ListeningPort {
  port: number;
  /** The address it is bound to: `*` for every address, `127.0.0.1`, `[::1]`. */
  address: string;
  pid: number;
  /** The program's name (`node`). */
  command: string;
  /** `http://localhost:<port>`. */
  url: string;
  /** The port is one of the space's own block. */
  inBlock: boolean;
}

/** A space's printed URLs and live ports. */
export interface SpaceListening {
  spaceId: string;
  /** The first port of the space's block, or null for a space without one. */
  portStart: number | null;
  urls: PrintedUrl[];
  ports: ListeningPort[];
  checkedAt: number;
}

/** One listening socket on this Mac, as `lsof` reports it. */
export interface Listener {
  pid: number;
  command: string;
  address: string;
  port: number;
}

const LOCAL_HOST = String.raw`(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\]|\[::\]|[a-z0-9-]+\.localhost|(?:\d{1,3}\.){3}\d{1,3}|[a-z0-9-]+\.local)`;
const URL_PATTERN = new RegExp(
  String.raw`\bhttps?://${LOCAL_HOST}(?::(\d{2,5}))?(?:/[^\s'"<>\`)\]]*)?`,
  'gi',
);

/** Strips terminal colors and cursor moves. */
// eslint-disable-next-line no-control-regex
const ANSI = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07]*(\x07|\x1b\\)|\x1b[@-Z\\-_]/g;

/** A printed address as you would open it: wildcard hosts become `localhost`, no trailing dots. */
function normalize(raw: string): string {
  return raw
    .replace(/[.,;:!?]+$/, '')
    .replace(/^(https?:\/\/)(?:0\.0\.0\.0|\[::\])(?=[:/]|$)/i, '$1localhost')
    .replace(/^(https?:\/\/[^/]+)\/$/i, '$1');
}

/** A dotted address counts only on this Mac or a private network (a LAN address a server prints). */
function privateHost(url: string): boolean {
  const ip = /^https?:\/\/((?:\d{1,3}\.){3}\d{1,3})(?=[:/]|$)/.exec(url)?.[1];
  if (!ip) return true;
  const [a, b] = ip.split('.').map(Number) as [number, number];
  return a === 127 || a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31);
}

/**
 * The local addresses printed in `text`, newest first, each once. Only local and private
 * addresses count: a link to docs on the web is not something the space serves.
 */
export function detectUrls(text: string): { url: string; port: number | null }[] {
  const seen = new Map<string, number | null>();
  const plain = text.replace(ANSI, '');
  for (const m of plain.matchAll(URL_PATTERN)) {
    const url = normalize(m[0]);
    const port = m[1] ? Number(m[1]) : null;
    if (port !== null && (port < 1 || port > 65535)) continue;
    if (!privateHost(url)) continue;
    // A later print moves it to the front.
    seen.delete(url);
    seen.set(url, port);
  }
  return [...seen].reverse().map(([url, port]) => ({ url, port }));
}

/**
 * Listening sockets from `lsof -nP -iTCP -sTCP:LISTEN -F pcn`: a `p` line starts a process,
 * `c` names it and each `n` line is one socket (`*:3000`, `127.0.0.1:5173`, `[::1]:8080`).
 */
export function parseLsofListeners(stdout: string): Listener[] {
  const out: Listener[] = [];
  const seen = new Set<string>();
  let pid = 0;
  let command = '';
  for (const line of stdout.split('\n')) {
    const tag = line[0];
    const value = line.slice(1);
    if (tag === 'p') {
      pid = Number(value);
      command = '';
    } else if (tag === 'c') command = value;
    else if (tag === 'n' && pid) {
      const m = /^(.*):(\d+)$/.exec(value.replace(/\s*\(LISTEN\)$/, ''));
      if (!m) continue;
      const key = `${pid}|${m[1]}|${m[2]}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ pid, command, address: m[1]!, port: Number(m[2]) });
    }
  }
  return out;
}

/**
 * A space's listening picture: the sockets its processes hold (or that sit in its port block,
 * whoever holds them), and the URLs its output printed, marked live when their port listens.
 */
export function spaceListening(input: {
  spaceId: string;
  portStart: number | null;
  /** Every process that belongs to the space right now. */
  pids: ReadonlySet<number>;
  listeners: readonly Listener[];
  printed: { source: PrintedUrl['source']; text: string }[];
  now: number;
}): SpaceListening {
  const inBlock = (port: number) =>
    input.portStart !== null && port >= input.portStart && port < input.portStart + PORT_BLOCK;
  const byPort = new Map<number, ListeningPort>();
  for (const l of input.listeners) {
    if (!input.pids.has(l.pid) && !inBlock(l.port)) continue;
    const known = byPort.get(l.port);
    // One row per port: a wildcard bind says more than a loopback one.
    if (known && !(l.address === '*' && known.address !== '*')) continue;
    byPort.set(l.port, {
      port: l.port,
      address: l.address,
      pid: l.pid,
      command: l.command,
      url: `http://localhost:${l.port}`,
      inBlock: inBlock(l.port),
    });
  }
  const ports = [...byPort.values()].sort((a, b) => a.port - b.port);
  const live = new Set(ports.map((p) => p.port));
  const urls = new Map<string, PrintedUrl>();
  for (const { source, text } of input.printed)
    for (const u of detectUrls(text))
      if (!urls.has(u.url)) urls.set(u.url, { ...u, source, live: u.port !== null && live.has(u.port) });
  return {
    spaceId: input.spaceId,
    portStart: input.portStart,
    // Live addresses first, then the newest.
    urls: [...urls.values()].sort((a, b) => Number(b.live) - Number(a.live)),
    ports,
    checkedAt: input.now,
  };
}
