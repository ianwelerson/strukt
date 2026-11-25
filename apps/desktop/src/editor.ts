import { protocol, type Session } from 'electron';
import { createReadStream } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { Readable } from 'node:stream';
import path from 'node:path';
import { EDITOR_SCHEME, frameUrl, rehTokenFile } from '@strukt/editor/frame';
import { EDITOR_PIN } from '@strukt/editor/pin';
import { struktPaths, type OpenedEditor } from '@strukt/shared';
import { engineMutation } from './engine';
import { editorFrameCsp } from './security';

/** Must run before the app is ready: the frame scheme behaves like https (storage, fetch, workers). */
export function registerEditorScheme(): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: EDITOR_SCHEME,
      // codeCache: V8 keeps the compiled workbench (12 MB of script) per space origin, so waking
      // or reloading a space's editor skips compiling it again.
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: true,
        corsEnabled: true,
        stream: true,
        codeCache: true,
      },
    },
  ]);
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.css': 'text/css',
  '.wasm': 'application/wasm',
  '.json': 'application/json',
  '.ttf': 'font/ttf',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

/** Resolves a frame request path inside `root`, or undefined when it would leave it. */
export function framePath(root: string, url: string): string | undefined {
  let pathname: string;
  try {
    pathname = decodeURIComponent(new URL(url).pathname).replace(/^\/+/, '') || 'index.html';
  } catch {
    return undefined;
  }
  const file = path.resolve(root, pathname);
  return file.startsWith(root + path.sep) ? file : undefined;
}

let rehPort: number | null = null;
/** The port of the REH the frames talk to, for the frame CSP and CORS. */
export const currentRehPort = (): number | null => rehPort;

/** Serves the built editor frame on `strukt-editor://<space>/` in `session`. */
export function serveEditorFrames(ses: Session, root: string, devServerUrl?: string): void {
  ses.protocol.handle(EDITOR_SCHEME, async (request) => {
    const file = framePath(root, request.url);
    if (!file) return new Response('Not found', { status: 404 });
    try {
      const info = await stat(file);
      if (!info.isFile()) return new Response('Not found', { status: 404 });
      const headers: Record<string, string> = {
        'Content-Type': MIME[path.extname(file)] ?? 'application/octet-stream',
        'Content-Length': String(info.size),
        'X-Content-Type-Options': 'nosniff',
      };
      if (file.endsWith('.html')) headers['Content-Security-Policy'] = editorFrameCsp(rehPort, devServerUrl);
      // Streamed from disk: each editor that loads reads about 20 MB of workbench, which as one
      // buffer sat in the main process (twice, with the copy) until the next garbage collection.
      return new Response(Readable.toWeb(createReadStream(file)) as ReadableStream<Uint8Array>, { headers });
    } catch {
      return new Response('Not found', { status: 404 });
    }
  });
}

interface DaemonOpened {
  spaceId: string;
  folder: string;
  remoteAuthority: string;
  commit: string;
  generation: number;
  extensionsRevision?: number;
  userData?: { settings: string; keybindings: string; snippets: Record<string, string> };
  /** The space's terminals' environment (from newer engines). */
  terminalEnv?: Record<string, string>;
}

/**
 * The frames' half of the version handshake (D19.2). Editor frames ship inside this app, built
 * against its pinned workbench; the editor server is the daemon's. When the daemon is another
 * build its server may speak another VS Code version, which the workbench can't talk to, so the
 * editor doesn't open and says what to do instead of failing halfway.
 */
export function checkFrameServer(serverCommit: string, frameCommit: string = EDITOR_PIN.commit): void {
  if (serverCommit === frameCommit) return;
  throw new Error(
    'The engine runs another version of the editor server than this app. Restart the engine in Settings › Advanced, then open the editor again.',
  );
}

/**
 * Opens a space's editor: the daemon starts the REH if needed and says where it is; the token
 * is read from the data folder here, so it never crosses the daemon API. The frame URL carries
 * nothing secret: the window posts `config` to the frame's own origin when the frame asks.
 */
export async function openEditor(spaceId: string): Promise<OpenedEditor> {
  const opened = (await engineMutation('editor.open', { spaceId })) as DaemonOpened;
  checkFrameServer(opened.commit);
  const connectionToken = (await readFile(rehTokenFile(struktPaths().home), 'utf8')).trim();
  rehPort = Number(opened.remoteAuthority.split(':')[1]) || null;
  return {
    url: frameUrl(opened.spaceId),
    config: {
      spaceId: opened.spaceId,
      folder: opened.folder,
      remoteAuthority: opened.remoteAuthority,
      connectionToken,
      commit: opened.commit,
      ...(opened.userData ? { userData: opened.userData } : {}),
      ...(opened.terminalEnv ? { terminalEnv: opened.terminalEnv } : {}),
    },
    generation: opened.generation,
    extensionsRevision: opened.extensionsRevision ?? 0,
  };
}

/** Where the built frame lives: next to the app when packaged, in apps/editor-frame in development. */
export function editorFrameRoot(isPackaged: boolean, resourcesPath: string, dirname: string): string {
  return isPackaged
    ? path.join(resourcesPath, 'editor-frame')
    : path.resolve(dirname, '../../../editor-frame/dist/editor-frame');
}
