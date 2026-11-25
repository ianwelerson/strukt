/**
 * Text generators (D24): addresses of chat completions endpoints. Browser-safe: no Node imports.
 */

/** Whether an address is on this Mac: it needs no key, works offline and costs nothing. */
export function isLocalUrl(url: string): boolean {
  try {
    const host = new URL(url).hostname.replace(/^\[|\]$/g, '');
    return host === '127.0.0.1' || host === 'localhost' || host === '::1';
  } catch {
    return false;
  }
}

/**
 * Checks an address you give: http or https, no user name or password in it, no query. Plain
 * http only on this Mac, so a key never crosses the network unencrypted. Returns it without a
 * trailing slash, or null when it can't be used.
 */
export function cleanBaseUrl(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  if (url.username || url.password || url.search || url.hash) return null;
  if (url.protocol === 'http:' && !isLocalUrl(url.href)) return null;
  return url.href.replace(/\/+$/, '');
}
