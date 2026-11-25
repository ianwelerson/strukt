/**
 * An MCP server's icon, for servers no built-in logo names: the favicon of the server's website.
 * The website is the remote server's own domain, or the homepage its npm or PyPI package lists.
 *
 * Only the website's address leaves the Mac: no server id, secret, header or cookie is sent.
 * Icons are cached on disk and refreshed weekly; offline and in low-bandwidth mode nothing is
 * fetched and the cached icon (if any) is used. Responses are size-capped, only image types are
 * kept, and SVGs with scripts, event handlers or outside references are dropped.
 */
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ServerConfig } from './config';

export type IconFetch = (url: string, init: RequestInit) => Promise<Response>;

export interface FaviconOptions {
  /** The cache folder (`<STRUKT_HOME>/icons`). */
  dir: string;
  /** Default: the global fetch. Tests pass a fake. */
  fetch?: IconFetch;
  now?: () => number;
  /** Offline or low-bandwidth: no fetches then. */
  network?: () => { offline: boolean; lowBandwidth: boolean };
  /** Per request. Default 4 s. */
  timeoutMs?: number;
}

/** The biggest icon kept. */
export const ICON_MAX_BYTES = 256 * 1024;
/** The most of a home page or package record read, to find its icon links. */
export const PAGE_MAX_BYTES = 512 * 1024;
/** A found icon is fetched again after a week. */
export const ICON_REFRESH_MS = 7 * 24 * 60 * 60_000;
/** A server without one is tried again after a day. */
export const ICON_RETRY_MS = 24 * 60 * 60_000;

const IMAGE_TYPES = new Set([
  'image/png',
  'image/x-icon',
  'image/vnd.microsoft.icon',
  'image/gif',
  'image/jpeg',
  'image/webp',
  'image/svg+xml',
]);

/** Code hosts and package indexes: their favicon is theirs, not the server's. */
const NOT_THE_SERVICE = new Set([
  'github.com',
  'www.github.com',
  'gitlab.com',
  'bitbucket.org',
  'codeberg.org',
  'npmjs.com',
  'www.npmjs.com',
  'pypi.org',
  'registry.npmjs.org',
]);

const NPX = new Set(['npx', 'bunx', 'pnpx']);
const DLX = new Set(['pnpm', 'yarn', 'bun']);

interface Cached {
  at: number;
  /** A data: URL, or null when none was found. */
  icon: string | null;
}

/** A host we may ask: a public name over https, never an address or a local name. */
export function isPublicHost(host: string): boolean {
  const h = host.toLowerCase();
  if (!h || h === 'localhost' || !h.includes('.')) return false;
  if (/\.(local|localhost|internal|lan|home|arpa)$/.test(h)) return false;
  if (/^[\d.]+$/.test(h) || h.includes(':') || h.startsWith('[')) return false;
  return /^[a-z0-9.-]+$/.test(h);
}

/** `mcp.sentry.dev` → [`mcp.sentry.dev`, `sentry.dev`]: the server's host, then its site. */
function hostsOf(host: string): string[] {
  const parts = host.split('.');
  const out = [host];
  if (parts.length >= 3) out.push(parts.slice(1).join('.'));
  return out.filter(isPublicHost);
}

const httpsHost = (value: string): string | null => {
  try {
    const u = new URL(value);
    return u.protocol === 'https:' && isPublicHost(u.hostname) ? u.hostname : null;
  } catch {
    return null;
  }
};

/** The package a runner starts: `npx -y @scope/pkg@1.2 --flag` → `@scope/pkg`. */
export function packageOf(config: ServerConfig): { index: 'npm' | 'pypi'; name: string } | null {
  if (config.transport !== 'stdio') return null;
  const program = config.command.split('/').pop() ?? config.command;
  let args = config.args;
  let index: 'npm' | 'pypi';
  if (NPX.has(program)) index = 'npm';
  else if (DLX.has(program) && (args[0] === 'dlx' || args[0] === 'x')) {
    index = 'npm';
    args = args.slice(1);
  } else if (program === 'uvx' || program === 'pipx') {
    index = 'pypi';
    if (program === 'pipx' && args[0] === 'run') args = args.slice(1);
  } else return null;
  let name: string | undefined;
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === '-p' || a === '--package' || a === '--from') {
      name = args[i + 1];
      break;
    }
    if (a.startsWith('--package=') || a.startsWith('--from=')) {
      name = a.slice(a.indexOf('=') + 1);
      break;
    }
    if (a.startsWith('-')) continue;
    name = a;
    break;
  }
  if (!name) return null;
  if (index === 'npm') {
    const at = name.indexOf('@', 1);
    if (at > 0) name = name.slice(0, at);
    return /^(@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*$/.test(name) ? { index, name } : null;
  }
  name = name.split(/[[=<>~!@ ]/)[0]!;
  return /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name) ? { index, name } : null;
}

/** Whether an SVG is plain drawing: no scripts, handlers, embedded HTML or outside references. */
export function isPlainSvg(text: string): boolean {
  if (!/<svg[\s>]/i.test(text)) return false;
  if (/<script|<foreignObject|<iframe|<embed|<object|<!ENTITY|@import/i.test(text)) return false;
  if (/\son[a-z]+\s*=/i.test(text)) return false;
  if (/javascript:/i.test(text)) return false;
  // Only in-document references (#id) or inline data.
  if (/(?:href|src)\s*=\s*["']\s*(?!#|data:image\/)/i.test(text)) return false;
  if (/url\(\s*["']?\s*(?!#|data:image\/)/i.test(text)) return false;
  return true;
}

/** The image type the bytes really are, or null. */
export function sniffImage(bytes: Uint8Array): string | null {
  const b = (i: number) => bytes[i] ?? -1;
  if (b(0) === 0x89 && b(1) === 0x50 && b(2) === 0x4e && b(3) === 0x47) return 'image/png';
  if (b(0) === 0 && b(1) === 0 && b(2) === 1 && b(3) === 0) return 'image/x-icon';
  if (b(0) === 0x47 && b(1) === 0x49 && b(2) === 0x46) return 'image/gif';
  if (b(0) === 0xff && b(1) === 0xd8 && b(2) === 0xff) return 'image/jpeg';
  if (b(0) === 0x52 && b(1) === 0x49 && b(2) === 0x46 && b(3) === 0x46 && b(8) === 0x57 && b(9) === 0x45)
    return 'image/webp';
  const head = new TextDecoder().decode(bytes.subarray(0, 1024)).trimStart();
  if (/^(<\?xml|<svg|<!--)/i.test(head) && /<svg[\s>]/i.test(head)) return 'image/svg+xml';
  return null;
}

/** Icon links in a page, best first: apple-touch-icon, then PNG or SVG icons, then the rest. */
export function iconLinksOf(html: string, base: string): string[] {
  const found: { href: string; rank: number }[] = [];
  for (const tag of html.match(/<link\b[^>]*>/gi) ?? []) {
    const attr = (name: string) =>
      new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i')
        .exec(tag)
        ?.slice(1)
        .find((v) => v !== undefined);
    const rel = attr('rel')?.toLowerCase().split(/\s+/) ?? [];
    const href = attr('href');
    if (!href) continue;
    const type = attr('type')?.toLowerCase() ?? '';
    let rank: number;
    if (rel.includes('apple-touch-icon') || rel.includes('apple-touch-icon-precomposed')) rank = 0;
    else if (rel.includes('icon')) rank = /png|svg/.test(type) || /\.(png|svg)(\?|$)/i.test(href) ? 1 : 2;
    else continue;
    try {
      const url = new URL(href, base);
      if (url.protocol === 'https:' && isPublicHost(url.hostname)) found.push({ href: url.href, rank });
    } catch {
      /* not a URL */
    }
  }
  return found.sort((a, b) => a.rank - b.rank).map((f) => f.href);
}

/** Reads a response body, stopping (and failing) past `max` bytes. */
async function readCapped(res: Response, max: number): Promise<Uint8Array | null> {
  const declared = Number(res.headers.get('content-length') ?? '');
  if (Number.isFinite(declared) && declared > max) return null;
  if (!res.body) return new Uint8Array(await res.arrayBuffer()).slice(0, max + 1);
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.byteLength;
  }
  return out;
}

/** A package name an index takes: `@scope/name` or `name`, nothing else. */
const PACKAGE_NAME = /^(@[a-z0-9][\w.-]{0,100}\/)?[a-z0-9][\w.-]{0,100}$/i;

/**
 * What a site's icon is looked up from, for a service that isn't connected yet (Discover, a
 * recommendation): an https address (its website or remote server), or `npm:<package>` and
 * `pypi:<package>`, whose listed homepage is used. Code hosts and package indexes are not the
 * service, so they give nothing. Null when it is none of these.
 */
export function siteConfig(site: string): ServerConfig | null {
  const value = site.trim();
  const pkg = /^(npm|pypi):(.+)$/.exec(value);
  if (pkg) {
    const name = pkg[2]!;
    if (!PACKAGE_NAME.test(name)) return null;
    return pkg[1] === 'npm'
      ? { transport: 'stdio', command: 'npx', args: ['-y', name], env: {}, secretEnv: [] }
      : { transport: 'stdio', command: 'uvx', args: [name], env: {}, secretEnv: [] };
  }
  const withScheme = /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(value) ? `https://${value}` : value;
  const host = httpsHost(withScheme);
  if (!host || NOT_THE_SERVICE.has(host)) return null;
  return { transport: 'http', url: `https://${host}/`, headers: {}, secretHeaders: [], oauth: false };
}

export function createFaviconResolver(options: FaviconOptions) {
  const doFetch: IconFetch = options.fetch ?? ((url, init) => globalThis.fetch(url, init));
  const now = options.now ?? Date.now;
  const timeoutMs = options.timeoutMs ?? 4000;
  const inFlight = new Map<string, Promise<string | null>>();

  /** GET over https to a public host, following up to three redirects that stay so. */
  async function get(
    url: string,
    accept: string,
    max: number,
  ): Promise<{ bytes: Uint8Array; type: string } | null> {
    let at = url;
    for (let hop = 0; hop < 4; hop++) {
      if (!httpsHost(at)) return null;
      const res = await doFetch(at, {
        headers: { accept },
        redirect: 'manual',
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (res.status >= 300 && res.status < 400) {
        const next = res.headers.get('location');
        await res.body?.cancel().catch(() => {});
        if (!next) return null;
        at = new URL(next, at).href;
        continue;
      }
      if (!res.ok) {
        await res.body?.cancel().catch(() => {});
        return null;
      }
      const bytes = await readCapped(res, max);
      if (!bytes) return null;
      const type = (res.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase();
      return { bytes, type };
    }
    return null;
  }

  async function json(url: string): Promise<Record<string, unknown> | null> {
    const got = await get(url, 'application/json', PAGE_MAX_BYTES);
    if (!got) return null;
    try {
      const v: unknown = JSON.parse(new TextDecoder().decode(got.bytes));
      return v && typeof v === 'object' ? (v as Record<string, unknown>) : null;
    } catch {
      return null;
    }
  }

  /** The homepage a package lists, when it is the service's own site. */
  async function homepageOf(pkg: { index: 'npm' | 'pypi'; name: string }): Promise<string | null> {
    if (pkg.index === 'npm') {
      const record = await json(`https://registry.npmjs.org/${pkg.name.replace('/', '%2F')}/latest`);
      return typeof record?.homepage === 'string' ? record.homepage : null;
    }
    const record = await json(`https://pypi.org/pypi/${encodeURIComponent(pkg.name)}/json`);
    const info = (record?.info ?? {}) as { home_page?: unknown; project_urls?: Record<string, unknown> };
    const urls = info.project_urls ?? {};
    const pick = [info.home_page, urls.Homepage, urls.homepage, urls.Home, urls.Documentation].find(
      (v): v is string => typeof v === 'string' && v.length > 0,
    );
    return pick ?? null;
  }

  /** The hosts whose favicon would be the server's, best first. */
  async function hostsFor(config: ServerConfig): Promise<string[]> {
    if (config.transport !== 'stdio') {
      const host = httpsHost(config.url);
      return host ? hostsOf(host) : [];
    }
    // A bridge to a remote server (`mcp-remote https://…`): that server's site.
    for (const a of config.args) {
      const host = httpsHost(a);
      if (host) return hostsOf(host);
    }
    const pkg = packageOf(config);
    if (!pkg) return [];
    const home = await homepageOf(pkg);
    const host = home ? httpsHost(home) : null;
    return host && !NOT_THE_SERVICE.has(host) ? [host] : [];
  }

  /** An image's bytes as a data: URL, when they are a kept type and safe to show. */
  function asDataUrl(bytes: Uint8Array, declared: string): string | null {
    const type = sniffImage(bytes);
    if (!type || !IMAGE_TYPES.has(type)) return null;
    // The server must call it an image too (some send icons as octet-stream).
    if (declared && !declared.startsWith('image/') && declared !== 'application/octet-stream') return null;
    if (type === 'image/svg+xml' && !isPlainSvg(new TextDecoder().decode(bytes))) return null;
    return `data:${type};base64,${Buffer.from(bytes).toString('base64')}`;
  }

  async function iconOfHost(host: string): Promise<string | null> {
    const candidates: string[] = [];
    const page = await get(`https://${host}/`, 'text/html', PAGE_MAX_BYTES).catch(() => null);
    if (page && (page.type === 'text/html' || page.type === ''))
      candidates.push(...iconLinksOf(new TextDecoder().decode(page.bytes), `https://${host}/`));
    candidates.push(`https://${host}/favicon.ico`);
    for (const url of [...new Set(candidates)].slice(0, 4)) {
      const got = await get(url, 'image/*', ICON_MAX_BYTES).catch(() => null);
      const data = got ? asDataUrl(got.bytes, got.type) : null;
      if (data) return data;
    }
    return null;
  }

  const fileOf = (key: string) => join(options.dir, `${key}.json`);

  function readCache(key: string): Cached | null {
    try {
      const v = JSON.parse(readFileSync(fileOf(key), 'utf8')) as Cached;
      if (typeof v.at !== 'number') return null;
      if (v.icon !== null && !(typeof v.icon === 'string' && v.icon.startsWith('data:image/'))) return null;
      return v;
    } catch {
      return null;
    }
  }

  function writeCache(key: string, value: Cached): void {
    try {
      mkdirSync(options.dir, { recursive: true, mode: 0o700 });
      const tmp = `${fileOf(key)}.${process.pid}.tmp`;
      writeFileSync(tmp, JSON.stringify(value), { mode: 0o600 });
      renameSync(tmp, fileOf(key));
    } catch {
      /* the cache is a convenience */
    }
  }

  async function fetchIcon(config: ServerConfig): Promise<string | null> {
    for (const host of await hostsFor(config).catch(() => [])) {
      const icon = await iconOfHost(host).catch(() => null);
      if (icon) return icon;
    }
    return null;
  }

  /** The cache key of a server: its command or URL, hashed (nothing secret is in either). */
  function keyOf(config: ServerConfig): string {
    const what = config.transport === 'stdio' ? [config.command, ...config.args].join('\u0000') : config.url;
    return createHash('sha256').update(what).digest('hex').slice(0, 32);
  }

  return {
    keyOf,

    /**
     * The server's icon as a data: URL, or null. Uses the cache while it is fresh, and only the
     * cache while offline or in low-bandwidth mode.
     */
    async resolve(config: ServerConfig): Promise<string | null> {
      const key = keyOf(config);
      const cached = readCache(key);
      const age = cached ? now() - cached.at : Infinity;
      if (cached && age < (cached.icon ? ICON_REFRESH_MS : ICON_RETRY_MS)) return cached.icon;
      const net = options.network?.();
      if (net?.offline || net?.lowBandwidth) return cached?.icon ?? null;
      let run = inFlight.get(key);
      if (!run) {
        run = fetchIcon(config)
          .then((icon) => {
            // A failed refresh keeps the icon you had.
            writeCache(key, { at: now(), icon: icon ?? cached?.icon ?? null });
            return icon ?? cached?.icon ?? null;
          })
          .finally(() => inFlight.delete(key));
        inFlight.set(key, run);
      }
      return run;
    },
  };
}

export type FaviconResolver = ReturnType<typeof createFaviconResolver>;
