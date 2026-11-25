/**
 * Links to items on a service (a deployment's page, an incident). Only `http:` and `https:` are
 * ever kept: `javascript:`, `file:`, custom schemes and relative paths are dropped, so the item
 * shows without a link. Specs are checked at parse time; fetched values again before rendering.
 */

const HTTP_URL = /^https?:\/\/[^\s"'<>\\]+$/i;

/** The URL itself when it is an absolute http(s) URL with a host, otherwise `null`. */
export function safeLink(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const url = value.trim();
  if (!HTTP_URL.test(url)) return null;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    if (!parsed.hostname) return null;
    // Credentials in a link would show a host that isn't the one you land on.
    if (parsed.username || parsed.password) return null;
    return url;
  } catch {
    return null;
  }
}

/** The host a link opens, shown before you click it ("example.com"). Empty for unsafe links. */
export function linkHost(value: unknown): string {
  const url = safeLink(value);
  return url ? new URL(url).host : '';
}

/** `true` when the value is an http(s) URL Strukt would open. */
export const isSafeLink = (value: unknown): value is string => safeLink(value) !== null;
