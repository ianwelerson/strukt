import { parseUserData, type UserData } from './workbench';

/**
 * What the host tells an editor frame when it opens it. The frame never asks the daemon itself:
 * the host (Electron main) passes this in the URL fragment, which is never sent over the network.
 */
export interface FrameConfig {
  /** The space this frame belongs to; also keys its storage. */
  spaceId: string;
  /** `127.0.0.1:<port>` of the local REH server. */
  remoteAuthority: string;
  /** Per-start connection token for the REH server. */
  connectionToken: string;
  /** Absolute path of the folder to open (the space's worktree). */
  folder: string;
  /** VS Code commit the server was pinned to; the workbench announces it in the handshake. */
  commit?: string;
  /** Your editor settings, keybindings and snippets, applied before the workbench starts. */
  userData?: UserData;
  /** The app's background (`#rrggbb`), painted before the workbench so a frame never flashes. */
  background?: string;
  /**
   * The theme the app shows now (the last editor theme): the workbench starts in it until its
   * own theme has loaded. Without it a new space's workbench starts light (the web default),
   * and the app, which follows the editor's theme, flashed light with it.
   */
  initialTheme?: InitialTheme;
  /** The space's title and branch: Source Control names the space's repository by them. */
  title?: string;
  branch?: string;
  /**
   * What the space's terminals get in their environment (R3-4): its port and the markers the
   * governor reads. Nothing secret: names and short plain values only.
   */
  terminalEnv?: Record<string, string>;
}

const ENV_NAME = /^[A-Z_][A-Z0-9_]{0,63}$/;
/** The most variables a frame takes for its terminals. */
export const MAX_TERMINAL_ENV = 16;

/**
 * Narrows an untrusted terminal environment: upper-case names, short single-line values, at
 * most 16. Anything else is dropped, never passed to a shell.
 */
export function parseTerminalEnv(value: unknown): Record<string, string> | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  const clean: Record<string, string> = {};
  for (const [key, v] of Object.entries(value).slice(0, MAX_TERMINAL_ENV)) {
    // eslint-disable-next-line no-control-regex
    if (ENV_NAME.test(key) && typeof v === 'string' && v.length <= 200 && !/[\u0000-\u001f]/.test(v))
      clean[key] = v;
  }
  return Object.keys(clean).length ? clean : undefined;
}

export interface InitialTheme {
  type: 'dark' | 'light';
  /** Workbench colors by key (`editor.background`), `#rrggbb` or `#rrggbbaa`. */
  colors: Record<string, string>;
}

const COLOR_KEY = /^[A-Za-z0-9.]{1,80}$/;
const HEX = /^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/;

/** Narrows an untrusted initial theme: a known type and at most 400 well-formed colors. */
export function parseInitialTheme(value: unknown): InitialTheme | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const { type, colors } = value as Record<string, unknown>;
  if (type !== 'dark' && type !== 'light') return undefined;
  if (typeof colors !== 'object' || colors === null) return undefined;
  const clean: Record<string, string> = {};
  for (const [key, color] of Object.entries(colors).slice(0, 400)) {
    if (COLOR_KEY.test(key) && typeof color === 'string' && HEX.test(color)) clean[key] = color;
  }
  return { type, colors: clean };
}

const AUTHORITY = /^127\.0\.0\.1:\d{2,5}$/;
const TOKEN = /^[A-Za-z0-9_-]{16,128}$/;
const SPACE = /^[A-Za-z0-9_-]{1,64}$/;
const COMMIT = /^[0-9a-f]{40}$/;

/** Validates a frame config from any source. Throws with a plain message when it is not valid. */
export function validateFrameConfig(get: (key: string) => unknown): FrameConfig {
  const text = (key: string) => {
    const value = get(key);
    return typeof value === 'string' ? value : '';
  };
  const spaceId = text('spaceId');
  const remoteAuthority = text('remoteAuthority');
  const connectionToken = text('connectionToken');
  const folder = text('folder');
  const rawCommit = get('commit');
  if (!SPACE.test(spaceId)) throw new Error('The editor needs a space id.');
  if (!AUTHORITY.test(remoteAuthority)) throw new Error('The editor server must be on 127.0.0.1.');
  if (!TOKEN.test(connectionToken)) throw new Error('The editor server token is missing.');
  if (!folder.startsWith('/') || folder.includes('\0'))
    throw new Error('The folder must be an absolute path.');
  if (
    rawCommit !== undefined &&
    rawCommit !== null &&
    (typeof rawCommit !== 'string' || !COMMIT.test(rawCommit))
  )
    throw new Error('The editor commit is not valid.');
  const commit = typeof rawCommit === 'string' ? rawCommit : undefined;
  const rawBackground = get('background');
  const background =
    typeof rawBackground === 'string' && /^#[0-9a-fA-F]{6}$/.test(rawBackground.trim())
      ? rawBackground.trim()
      : undefined;
  const initialTheme = parseInitialTheme(get('initialTheme'));
  const label = (key: string) => {
    const v = get(key);
    // eslint-disable-next-line no-control-regex
    return typeof v === 'string' && v.trim() && v.length <= 200 && !/[\u0000-\u001f]/.test(v)
      ? v.trim()
      : undefined;
  };
  const terminalEnv = parseTerminalEnv(get('terminalEnv'));
  const title = label('title');
  const branch = label('branch');
  const rawUserData = get('userData');
  const userData = rawUserData === undefined ? undefined : parseUserData(rawUserData);
  if (rawUserData !== undefined && !userData) throw new Error('The editor settings are not valid.');
  return {
    spaceId,
    remoteAuthority,
    connectionToken,
    folder,
    ...(commit ? { commit } : {}),
    ...(userData ? { userData } : {}),
    ...(background ? { background } : {}),
    ...(initialTheme ? { initialTheme } : {}),
    ...(title ? { title } : {}),
    ...(branch ? { branch } : {}),
    ...(terminalEnv ? { terminalEnv } : {}),
  };
}

/**
 * Reads the frame config from a URL fragment like `#spaceId=…&remoteAuthority=…`. Only the
 * measurement harness (`apps/editor-frame/spike`) passes it this way; the app posts it to the
 * frame after it loads, so the token is never in a URL or an attribute.
 */
export function parseFrameConfig(hash: string): FrameConfig {
  const params = new URLSearchParams(hash.replace(/^#/, ''));
  return validateFrameConfig((key) => params.get(key) ?? undefined);
}

/** The space id in a frame URL's fragment (`#spaceId=…`), which carries nothing secret. */
export function frameSpaceId(hash: string): string | undefined {
  const id = new URLSearchParams(hash.replace(/^#/, '')).get('spaceId') ?? '';
  return SPACE.test(id) ? id : undefined;
}

export const HELLO_MESSAGE = 'strukt-editor-hello';
export const CONFIG_MESSAGE = 'strukt-editor-config';

/** A frame asks its host for its connection once its script runs. */
export interface FrameHelloMessage {
  type: typeof HELLO_MESSAGE;
  spaceId: string;
}

/** The host answers with the connection, posted to the frame's own origin only. */
export interface FrameConfigMessage {
  type: typeof CONFIG_MESSAGE;
  config: FrameConfig;
}

/** Narrows an untrusted message to a valid config message's config, or undefined. */
export function parseConfigMessage(data: unknown): FrameConfig | undefined {
  if (typeof data !== 'object' || data === null) return undefined;
  const message = data as Record<string, unknown>;
  if (message.type !== CONFIG_MESSAGE) return undefined;
  const config = message.config;
  if (typeof config !== 'object' || config === null) return undefined;
  try {
    return validateFrameConfig((key) => (config as Record<string, unknown>)[key]);
  } catch {
    return undefined;
  }
}

/** The workspace URI the workbench opens: the folder on the REH server. */
export function workspaceUri(config: Pick<FrameConfig, 'remoteAuthority' | 'folder'>): string {
  const path = config.folder
    .split('/')
    .map((part) => encodeURIComponent(part))
    .join('/');
  return `vscode-remote://${config.remoteAuthority}${path}`;
}

/** True when `path` is the folder or inside it, with no `..` or `.` segments. */
export function isInsideFolder(folder: string, path: string): boolean {
  if (!path.startsWith('/') || path.split('/').some((part) => part === '..' || part === '.')) return false;
  const root = folder.endsWith('/') ? folder.slice(0, -1) : folder;
  return path === root || path.startsWith(`${root}/`);
}

/** Builds the fragment a host appends to the frame URL. */
export function frameHash(config: FrameConfig): string {
  const params = new URLSearchParams();
  params.set('spaceId', config.spaceId);
  params.set('remoteAuthority', config.remoteAuthority);
  params.set('connectionToken', config.connectionToken);
  params.set('folder', config.folder);
  if (config.commit) params.set('commit', config.commit);
  return `#${params.toString()}`;
}

/** The scheme the desktop app serves editor frames from. */
export const EDITOR_SCHEME = 'strukt-editor';

const BASE32 = 'abcdefghijklmnopqrstuvwxyz234567';

/** RFC 4648 base32 in lowercase, without padding: one-to-one, and only letters and digits. */
function base32(bytes: Uint8Array): string {
  let out = '';
  let bits = 0;
  let value = 0;
  for (const b of bytes) {
    value = (value << 8) | b;
    bits += 8;
    while (bits >= 5) {
      out += BASE32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += BASE32[(value << (5 - bits)) & 31];
  return out;
}

/**
 * The origin host of a space's frame. Each space gets its own origin, so its workbench storage
 * (IndexedDB, local storage, cache) is its own. Hosts are case-insensitive, so the exact id is
 * written in base32 (lowercase letters and digits): two ids that differ only in case or in `_`
 * and `-` get different origins. A host label holds 63 characters at most, so a longer id is
 * split into labels with dots.
 */
export function frameHost(spaceId: string): string {
  if (!SPACE.test(spaceId)) throw new Error('The editor needs a space id.');
  const encoded = base32(new TextEncoder().encode(spaceId));
  return encoded.match(/.{1,63}/g)!.join('.');
}

/** A frame host as `frameHost` makes them: base32 labels joined with dots. */
export const FRAME_HOST = /^[a-z2-7]{1,63}(\.[a-z2-7]{1,63})*$/;

/**
 * `strukt-editor://<space>/index.html#spaceId=<id>`: where a space's frame loads. Nothing secret
 * is in it; the host posts the connection to the frame once it loads (`FrameConfigMessage`).
 */
export function frameUrl(spaceId: string): string {
  return `${EDITOR_SCHEME}://${frameHost(spaceId)}/index.html#spaceId=${encodeURIComponent(spaceId)}`;
}

/** True for URLs served from an editor frame origin. */
export const isFrameUrl = (url: string | undefined): boolean => !!url?.startsWith(`${EDITOR_SCHEME}://`);

/** `strukt-editor://<host>` for a frame URL, or undefined. */
export function frameOrigin(url: string | undefined): string | undefined {
  if (!url || !isFrameUrl(url)) return undefined;
  const host = url.slice(EDITOR_SCHEME.length + 3).split(/[/?#]/)[0];
  return host && FRAME_HOST.test(host) ? `${EDITOR_SCHEME}://${host}` : undefined;
}

/**
 * The editor frame's Content Security Policy. Scripts only from the frame itself, plus
 * WebAssembly for TextMate grammars; network only to the local REH and Open VSX.
 */
export function frameCsp(options: { rehPort: number | null; ancestors: string }): string {
  const reh = options.rehPort ? `http://127.0.0.1:${options.rehPort}` : '';
  const ws = options.rehPort ? `ws://127.0.0.1:${options.rehPort}` : '';
  const join = (...parts: string[]) => parts.filter(Boolean).join(' ');
  return [
    "default-src 'self'",
    "script-src 'self' 'wasm-unsafe-eval'",
    "worker-src 'self' blob:",
    "style-src 'self' 'unsafe-inline'",
    join("img-src 'self' data: blob: https:", reh),
    join("font-src 'self' data:", reh),
    join("media-src 'self'", reh),
    join(
      "connect-src 'self'",
      ws,
      reh,
      'https://open-vsx.org https://*.open-vsx.org https://openvsxorg.blob.core.windows.net',
    ),
    "frame-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    `frame-ancestors ${options.ancestors}`,
  ].join('; ');
}

/** Where the daemon's editor supervisor keeps the REH connection token, under the data folder. */
export const rehTokenFile = (home: string): string => `${home}/editor/run/reh-token`;
