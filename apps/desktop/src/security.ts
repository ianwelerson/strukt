import type { BrowserWindowConstructorOptions } from 'electron';
import { EDITOR_SCHEME, frameCsp, frameOrigin, isFrameUrl } from '@strukt/editor/frame';
import { DEFAULT_KEYCHAIN_SERVICE, keychainServiceFor } from '@strukt/shared';

/** Web preferences every window gets: sandboxed, isolated, no Node in the page. */
export const secureWebPreferences = (preload: string): BrowserWindowConstructorOptions['webPreferences'] => ({
  preload,
  sandbox: true,
  contextIsolation: true,
  nodeIntegration: false,
  nodeIntegrationInWorker: false,
  webSecurity: true,
  allowRunningInsecureContent: false,
  spellcheck: false,
});

/** Content Security Policy for the renderer. The dev server needs its own origin and websocket. */
export function contentSecurityPolicy(devServerUrl?: string): string {
  const dev = devServerUrl ? new URL(devServerUrl) : undefined;
  const self = dev ? `'self' ${dev.origin}` : "'self'";
  const connect = dev ? `${self} ws://${dev.host}` : self;
  return [
    `default-src ${self}`,
    // Dev only: the React refresh preamble is an inline script. Production stays 'self'.
    `script-src ${self}${dev ? " 'unsafe-inline'" : ''}`,
    `style-src ${self} 'unsafe-inline'`,
    `img-src ${self} data:`,
    `font-src ${self} data:`,
    `connect-src ${connect}`,
    // Editor frames (one per warm space) are served on their own scheme; see ADR 0004.
    `frame-src ${EDITOR_SCHEME}:`,
    "object-src 'none'",
    "base-uri 'none'",
    "frame-ancestors 'none'",
  ].join('; ');
}

/**
 * Only the app's own page may load in an app window: its file (any hash), or the dev server's
 * origin under `pnpm dev`. Any other file on the Mac would get the preload bridge too (D19.4).
 */
export function isAllowedNavigation(
  url: string,
  allowed: { devServerUrl?: string | undefined; rendererUrl?: string | undefined },
): boolean {
  let target: URL;
  try {
    target = new URL(url);
  } catch {
    return false;
  }
  if (allowed.devServerUrl) return target.origin === new URL(allowed.devServerUrl).origin;
  if (!allowed.rendererUrl || target.protocol !== 'file:') return false;
  const own = new URL(allowed.rendererUrl);
  return target.pathname === own.pathname && target.search === '';
}

/** The shell's origin as a CSP source, for the editor frame's `frame-ancestors`. */
export const shellAncestor = (devServerUrl?: string): string =>
  devServerUrl ? new URL(devServerUrl).origin : 'file:';

type Headers = Record<string, string | string[]>;

/**
 * Response headers for every request in the app's session:
 * - editor frame pages keep the CSP their protocol handler set;
 * - the local REH's fonts and images get CORS for the frame that asked (it sends none);
 * - everything else gets the shell's CSP.
 */
export function responseHeaders(
  details: { url: string; frameUrl?: string | undefined; responseHeaders?: Headers | undefined },
  options: { devServerUrl?: string | undefined; rehPort: number | null },
): Headers {
  const headers: Headers = { ...details.responseHeaders };
  if (isFrameUrl(details.url)) return headers;
  if (options.rehPort && details.url.startsWith(`http://127.0.0.1:${options.rehPort}/`)) {
    const origin = frameOrigin(details.frameUrl);
    if (origin) headers['Access-Control-Allow-Origin'] = [origin];
    return headers;
  }
  headers['Content-Security-Policy'] = [contentSecurityPolicy(options.devServerUrl)];
  return headers;
}

/** The editor frame's CSP, allowing only the shell to embed it. */
export const editorFrameCsp = (rehPort: number | null, devServerUrl?: string): string =>
  frameCsp({ rehPort, ancestors: shellAncestor(devServerUrl) });

/** Permissions an editor frame may use: paste and copy in the editor. Everything else is denied. */
const EDITOR_PERMISSIONS = new Set(['clipboard-read', 'clipboard-sanitized-write']);

export const isAllowedPermission = (permission: string, requestingUrl: string | undefined): boolean =>
  EDITOR_PERMISSIONS.has(permission) && isFrameUrl(requestingUrl);

/** Sub-frames may load only editor frames (and the blank pages the workbench uses). */
export const isAllowedSubframe = (url: string): boolean =>
  isFrameUrl(url) || url === 'about:blank' || url === 'about:srcdoc';

/**
 * Whether this run may use Chromium's storage key in your login Keychain ("Strukt Safe Storage").
 * Only the default data folder does. Any other (`STRUKT_HOME` for a test or a perf run) gets a
 * stand-in key with `use-mock-keychain`, as its engine gets its own Keychain service.
 * A test build is signed ad hoc, so macOS asks whether each new build may read the key. With no
 * one there to answer, the cookie store waits, and every WebSocket waits on it: the editor never
 * reaches its server.
 */
export const usesLoginKeychain = (home: string, defaultHome?: string): boolean =>
  keychainServiceFor(home, defaultHome) === DEFAULT_KEYCHAIN_SERVICE;
