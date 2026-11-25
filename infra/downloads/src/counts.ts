import type { CfRequest, D1Like } from './env.ts';
import type { FileInfo } from './releases.ts';

/**
 * One count per served file, kept as a daily total per version, Mac type, kind, country and
 * referring site. No IP address, user agent or anything else about the person is stored, and
 * there is no row per download to tie back to anyone.
 */
export interface CountKey {
  day: string;
  version: string;
  arch: string;
  kind: FileInfo['kind'];
  country: string;
  referrer: string;
}

/** The referring site's host only (`strukt.app`), never its path or query. Empty when none. */
export function referrerHost(header: string | null): string {
  if (!header) return '';
  try {
    const url = new URL(header);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return '';
    return url.hostname
      .toLowerCase()
      .replace(/^www\./, '')
      .slice(0, 100);
  } catch {
    return '';
  }
}

/** Cloudflare's two-letter country code (XX unknown, T1 Tor). Empty when missing. */
export function countryOf(request: CfRequest): string {
  const c = request.cf?.country;
  return typeof c === 'string' && /^[A-Z0-9]{2}$/.test(c) ? c : '';
}

export function countKey(info: FileInfo, request: CfRequest, now: Date): CountKey {
  return {
    day: now.toISOString().slice(0, 10),
    version: info.version,
    arch: info.arch,
    kind: info.kind,
    country: countryOf(request),
    referrer: info.kind === 'download' ? referrerHost(request.headers.get('referer')) : '',
  };
}

export const COUNT_SQL =
  'INSERT INTO counts (day, version, arch, kind, country, referrer, count) VALUES (?, ?, ?, ?, ?, ?, 1) ' +
  'ON CONFLICT (day, version, arch, kind, country, referrer) DO UPDATE SET count = count + 1';

export async function recordCount(db: D1Like, key: CountKey): Promise<void> {
  await db.prepare(COUNT_SQL).bind(key.day, key.version, key.arch, key.kind, key.country, key.referrer).run();
}

/**
 * Whether a request counts as one download: a GET of the whole file or of its first bytes.
 * Resumed and parallel range requests for later parts are the same download.
 */
export function counts(method: string, rangeOffset: number | undefined): boolean {
  return method === 'GET' && (rangeOffset === undefined || rangeOffset === 0);
}
