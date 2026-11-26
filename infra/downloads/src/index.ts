/**
 * The downloads Worker on downloads.strukt.app, in front of the `strukt` R2 bucket.
 *
 *   GET /releases/<version>/<file>                 a DMG or ZIP, counted in D1 (signed in)
 *   GET /updates/<channel>/darwin-<arch>/releases.json   the update feed for one Mac type
 *   GET /updates/files/<version>/<zip>             an update ZIP, counted in D1 (open)
 *   GET /latest[?mac=arm64|x64][&channel=alpha|stable]  redirects to the newest DMG (signed in)
 *   GET /latest.json                               the newest version per channel (signed in)
 *   GET /stats, /stats.json                        the counts (signed in)
 *
 * Downloads aren't public yet, so everything a person downloads is behind Cloudflare Access, the
 * same sign-in as the stats, and checked here too. Only the updater's feed and ZIPs are open, so
 * installed test builds keep updating themselves.
 */
import { verifyAccess, type FetchCerts } from './access.ts';
import { countKey, counts, recordCount } from './counts.ts';
import type { CfRequest, Env, R2ObjectBodyLike, R2ObjectLike, WorkerContext } from './env.ts';
import {
  ARCHES,
  CHANNELS,
  fileKey,
  isArch,
  isChannel,
  manifestKey,
  newestFor,
  parseFileKey,
  parseManifest,
  squirrelFeed,
  type Arch,
  type Channel,
  type ChannelManifest,
} from './releases.ts';
import { readStats, sinceFrom, statsPage } from './stats.ts';

export const SITE = 'https://strukt.app';

const text = (body: string, status: number, headers: Record<string, string> = {}) =>
  new Response(body, { status, headers: { 'content-type': 'text/plain; charset=utf-8', ...headers } });
const json = (body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    headers: { 'content-type': 'application/json; charset=utf-8', ...headers },
  });

async function readManifest(env: Env, channel: Channel): Promise<ChannelManifest> {
  const obj = await env.BUCKET.get(manifestKey(channel));
  if (!obj || !('text' in obj)) return parseManifest(null, channel);
  try {
    return parseManifest(JSON.parse(await obj.text()), channel);
  } catch {
    return parseManifest(null, channel);
  }
}

/** The Mac type: `?mac=`, else Chromium's architecture hint, else Apple silicon (most Macs). */
export function archOf(request: Request, url: URL): Arch {
  const asked = url.searchParams.get('mac') ?? url.searchParams.get('arch');
  if (isArch(asked)) return asked;
  const hint = request.headers.get('sec-ch-ua-arch')?.replace(/"/g, '').toLowerCase();
  if (hint === 'x86') return 'x64';
  return 'arm64';
}

async function latest(request: Request, url: URL, env: Env): Promise<Response> {
  const arch = archOf(request, url);
  const asked = url.searchParams.get('channel');
  const order: Channel[] = isChannel(asked) ? [asked] : ['stable', 'alpha'];
  for (const channel of order) {
    const r = newestFor(await readManifest(env, channel), arch);
    if (r)
      return new Response(null, {
        status: 302,
        headers: { location: `/${fileKey(r.version, r.files[arch]!.dmg)}`, 'cache-control': 'no-store' },
      });
  }
  return text('No release is available yet.', 404, { 'cache-control': 'no-store' });
}

async function latestJson(url: URL, env: Env): Promise<Response> {
  const out: Record<string, unknown> = {};
  for (const channel of CHANNELS) {
    const m = await readManifest(env, channel);
    const r = m.releases[0];
    out[channel] = r
      ? {
          version: r.version,
          date: r.date,
          files: Object.fromEntries(
            ARCHES.filter((a) => r.files[a]).map((a) => [
              a,
              `${url.origin}/${fileKey(r.version, r.files[a]!.dmg)}`,
            ]),
          ),
        }
      : null;
  }
  return json(out, { 'access-control-allow-origin': '*', 'cache-control': 'public, max-age=60' });
}

async function feed(url: URL, env: Env, channel: string, arch: string): Promise<Response> {
  if (!isChannel(channel) || !isArch(arch)) return text('Not found.', 404);
  return json(squirrelFeed(await readManifest(env, channel), arch, url.origin), {
    'cache-control': 'public, max-age=300',
  });
}

/** The byte range R2 served, as a Content-Range header. */
function contentRange(obj: R2ObjectLike): { offset: number; header: string } | undefined {
  const r = obj.range;
  if (!r) return undefined;
  let offset: number;
  let length: number;
  if (r.suffix !== undefined) {
    length = Math.min(r.suffix, obj.size);
    offset = obj.size - length;
  } else {
    offset = r.offset ?? 0;
    length = r.length ?? obj.size - offset;
  }
  return { offset, header: `bytes ${offset}-${offset + length - 1}/${obj.size}` };
}

async function file(
  request: CfRequest,
  key: string,
  env: Env,
  ctx: WorkerContext,
  now: Date,
): Promise<Response> {
  const info = parseFileKey(key);
  if (!info) return text('Not found.', 404);
  const headers = new Headers();
  // Files never change. A DMG sits behind Access, so shared caches must not keep it for others.
  headers.set(
    'cache-control',
    info.kind === 'update' ? 'public, max-age=31536000, immutable' : 'private, max-age=31536000, immutable',
  );
  headers.set('accept-ranges', 'bytes');
  headers.set('content-disposition', `attachment; filename="${info.name}"`);

  if (request.method === 'HEAD') {
    const obj = await env.BUCKET.head(key);
    if (!obj) return text('Not found.', 404);
    obj.writeHttpMetadata(headers);
    headers.set('etag', obj.httpEtag);
    headers.set('content-length', String(obj.size));
    return new Response(null, { headers });
  }

  const ranged = request.headers.has('range');
  const obj = await env.BUCKET.get(
    key,
    ranged ? { range: request.headers, onlyIf: request.headers } : { onlyIf: request.headers },
  );
  if (!obj) return text('Not found.', 404);
  obj.writeHttpMetadata(headers);
  headers.set('etag', obj.httpEtag);
  // A failed precondition gives metadata without a body: an If-None-Match or If-Modified-Since
  // that matched is "not modified" (with or without a range), an If-Match that failed is 412.
  if (!('body' in obj)) {
    const notModified = request.headers.has('if-none-match') || request.headers.has('if-modified-since');
    return new Response(null, { status: notModified ? 304 : 412, headers });
  }
  const body = obj as R2ObjectBodyLike;
  const range = ranged ? contentRange(body) : undefined;
  if (range) headers.set('content-range', range.header);
  if (counts(request.method, range?.offset))
    ctx.waitUntil(recordCount(env.DB, countKey(info, request, now)).catch(() => {}));
  return new Response(body.body, { status: range ? 206 : 200, headers });
}

export interface Options {
  now?: () => Date;
  fetchCerts?: FetchCerts;
}

/**
 * The signed-in owner's email from the Cloudflare Access token, or a response refusing the
 * request. Without Access set up nothing behind it opens.
 */
async function signedIn(
  request: Request,
  env: Env,
  opts: Options,
  what: string,
): Promise<{ email: string } | Response> {
  if (!env.ACCESS_TEAM_DOMAIN || !env.ACCESS_AUD) return text('Not found.', 404);
  const email = await verifyAccess(request.headers.get('cf-access-jwt-assertion'), {
    teamDomain: env.ACCESS_TEAM_DOMAIN,
    aud: env.ACCESS_AUD,
    ...(opts.fetchCerts ? { fetchCerts: opts.fetchCerts } : {}),
    now: () => (opts.now ?? (() => new Date()))().getTime(),
  });
  if (email === null)
    return text(`Sign in through Cloudflare Access to ${what}.`, 403, { 'cache-control': 'no-store' });
  return { email };
}

async function stats(
  request: Request,
  url: URL,
  env: Env,
  opts: Options,
  asJson: boolean,
): Promise<Response> {
  const who = await signedIn(request, env, opts, 'see the stats');
  if (who instanceof Response) return who;
  const email = who.email;
  const now = (opts.now ?? (() => new Date()))();
  const days = url.searchParams.get('days');
  const s = await readStats(env.DB, sinceFrom(days, now));
  const privateHeaders = { 'cache-control': 'private, no-store' };
  if (asJson) return json(s, privateHeaders);
  return new Response(statsPage(s, now, email, days), {
    headers: { 'content-type': 'text/html; charset=utf-8', ...privateHeaders },
  });
}

export async function handle(request: CfRequest, env: Env, ctx: WorkerContext, opts: Options = {}) {
  const url = new URL(request.url);
  const path = url.pathname;
  if (request.method !== 'GET' && request.method !== 'HEAD')
    return text('Method not allowed.', 405, { allow: 'GET, HEAD' });
  if (path === '/' || path === '') return Response.redirect(SITE, 302);
  const now = () => (opts.now ?? (() => new Date()))();
  // Downloads for people: signed in only, until they are public.
  if (path === '/latest' || path === '/latest.json' || path.startsWith('/releases/')) {
    const who = await signedIn(request, env, opts, 'download Strukt');
    if (who instanceof Response) return who;
  }
  if (path === '/latest') return latest(request, url, env);
  if (path === '/latest.json') return latestJson(url, env);
  if (path === '/stats' || path === '/stats/') return stats(request, url, env, opts, false);
  if (path === '/stats.json') return stats(request, url, env, opts, true);
  const f = /^\/updates\/([^/]+)\/darwin-([^/]+)\/releases\.json$/.exec(path);
  if (f) return feed(url, env, f[1]!, f[2]!);
  if (path.startsWith('/releases/') || path.startsWith('/updates/files/')) {
    let key: string;
    try {
      key = decodeURIComponent(path.slice(1));
    } catch {
      return text('Not found.', 404);
    }
    const update = key.startsWith('updates/files/');
    if (update) {
      key = `releases/${key.slice('updates/files/'.length)}`;
      // The open path serves update ZIPs only, never a DMG.
      if (parseFileKey(key)?.kind !== 'update') return text('Not found.', 404);
    }
    return file(request, key, env, ctx, now());
  }
  return text('Not found.', 404);
}

export default {
  fetch: (request: CfRequest, env: Env, ctx: WorkerContext) => handle(request, env, ctx),
};
