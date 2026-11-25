import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ protocol: { registerSchemesAsPrivileged: vi.fn() } }));
const { checkFrameServer, editorFrameRoot, framePath, serveEditorFrames } = await import('./editor');

/** The handler `serveEditorFrames` registers, on a stand-in session. */
function frameHandler(root: string): (request: Request) => Promise<Response> {
  let handler: ((request: Request) => Promise<Response>) | undefined;
  const ses = { protocol: { handle: (_scheme: string, h: typeof handler) => (handler = h) } };
  serveEditorFrames(ses as never, root);
  return handler!;
}

describe('editor frame files', () => {
  it('serves files from the frame build only', () => {
    expect(framePath('/app/frame', 'strukt-editor://spc-1/index.html')).toBe('/app/frame/index.html');
    expect(framePath('/app/frame', 'strukt-editor://spc-1/')).toBe('/app/frame/index.html');
    expect(framePath('/app/frame', 'strukt-editor://spc-1/assets/a.js?x=1')).toBe('/app/frame/assets/a.js');
    expect(framePath('/app/frame', 'strukt-editor://spc-1/../../etc/passwd')).toBe('/app/frame/etc/passwd');
    // The URL parser folds encoded dots too; nothing resolves outside the build.
    expect(framePath('/app/frame', 'strukt-editor://spc-1/%2e%2e/%2e%2e/etc/passwd')).toBe(
      '/app/frame/etc/passwd',
    );
    expect(framePath('/app/frame', 'strukt-editor://spc-1/..%2Fsecret')).toBeUndefined();
    expect(framePath('/app/frame', 'strukt-editor://spc-1/%E0%A4%A')).toBeUndefined();
  });

  it('streams a file from disk instead of holding it whole in memory', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'strukt-frame-'));
    try {
      mkdirSync(path.join(root, 'assets'));
      // Like the workbench's bundle: large enough that a stream gives it in many pieces.
      const big = 'x'.repeat(4 * 2 ** 20);
      writeFileSync(path.join(root, 'assets', 'index.js'), big);
      writeFileSync(path.join(root, 'index.html'), '<!doctype html>');
      const handle = frameHandler(root);

      const response = await handle(new Request('strukt-editor://spc-1/assets/index.js'));
      expect(response.status).toBe(200);
      expect(response.headers.get('Content-Type')).toBe('text/javascript');
      expect(response.headers.get('Content-Length')).toBe(String(big.length));
      const reader = response.body!.getReader();
      let chunks = 0;
      let bytes = 0;
      for (let r = await reader.read(); !r.done; r = await reader.read()) {
        chunks++;
        bytes += r.value.byteLength;
      }
      expect(bytes).toBe(big.length);
      expect(chunks).toBeGreaterThan(8);

      const page = await handle(new Request('strukt-editor://spc-1/index.html'));
      expect(page.headers.get('Content-Security-Policy')).toBeTruthy();
      expect(await page.text()).toBe('<!doctype html>');
      expect((await handle(new Request('strukt-editor://spc-1/missing.js'))).status).toBe(404);
      expect((await handle(new Request('strukt-editor://spc-1/assets'))).status).toBe(404);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('finds the build next to the app or in the repo', () => {
    expect(editorFrameRoot(true, '/App/Resources', '/x')).toBe('/App/Resources/editor-frame');
    expect(editorFrameRoot(false, '/r', '/repo/apps/desktop/.vite/build')).toBe(
      '/repo/apps/editor-frame/dist/editor-frame',
    );
  });
});

describe('editor frames and the editor server', () => {
  it('opens only when the server speaks the workbench version the frames were built with', () => {
    const commit = 'a'.repeat(40);
    expect(() => checkFrameServer(commit, commit)).not.toThrow();
    expect(() => checkFrameServer('b'.repeat(40), commit)).toThrow(
      /Restart the engine in Settings › Advanced/,
    );
  });
});
