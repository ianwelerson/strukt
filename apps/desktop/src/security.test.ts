import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  contentSecurityPolicy,
  editorFrameCsp,
  isAllowedNavigation,
  isAllowedPermission,
  isAllowedSubframe,
  responseHeaders,
  secureWebPreferences,
  shellAncestor,
  usesLoginKeychain,
} from './security';

describe('window security', () => {
  it('sandboxes and isolates every window', () => {
    expect(secureWebPreferences('/p.js')).toMatchObject({
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
    });
  });

  it('allows only the app itself in production', () => {
    const csp = contentSecurityPolicy();
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).not.toContain('localhost');
    expect(csp).not.toContain("unsafe-inline' ; ");
    expect(csp).toMatch(/script-src 'self';/);
  });

  it('adds the dev server and its websocket in development', () => {
    const csp = contentSecurityPolicy('http://localhost:5173/');
    expect(csp).toContain('http://localhost:5173');
    expect(csp).toContain('ws://localhost:5173');
  });

  it('blocks navigation to remote pages', () => {
    const built = { rendererUrl: 'file:///app/renderer/main_window/index.html' };
    expect(isAllowedNavigation('https://example.com', built)).toBe(false);
    expect(isAllowedNavigation('file:///app/renderer/main_window/index.html', built)).toBe(true);
    expect(isAllowedNavigation('file:///app/renderer/main_window/index.html#/work', built)).toBe(true);
    const dev = { devServerUrl: 'http://localhost:5173/' };
    expect(isAllowedNavigation('http://localhost:5173/x', dev)).toBe(true);
  });

  it("allows no other file on the Mac: it would get the app's bridge (D19.4)", () => {
    const built = { rendererUrl: 'file:///app/renderer/main_window/index.html' };
    expect(isAllowedNavigation('file:///tmp/evil.html', built)).toBe(false);
    expect(isAllowedNavigation('file:///Users/me/Downloads/index.html', built)).toBe(false);
    expect(isAllowedNavigation('file:///app/renderer/main_window/index.html?x=1', built)).toBe(false);
    expect(isAllowedNavigation('file:///app/index.html', {})).toBe(false);
    // A port that only starts like the dev server's is another origin.
    expect(isAllowedNavigation('http://localhost:51739/', { devServerUrl: 'http://localhost:5173' })).toBe(
      false,
    );
    expect(isAllowedNavigation('not a url', built)).toBe(false);
  });
});

describe('editor frames', () => {
  it('lets the shell embed editor frames and nothing else', () => {
    expect(contentSecurityPolicy()).toContain('frame-src strukt-editor:;');
    expect(isAllowedSubframe('strukt-editor://onyggxzr/index.html')).toBe(true);
    expect(isAllowedSubframe('about:blank')).toBe(true);
    expect(isAllowedSubframe('https://example.com/')).toBe(false);
    expect(isAllowedSubframe('file:///etc/passwd')).toBe(false);
  });

  it('keeps the frame CSP, adds CORS for the frame on REH responses, and sets the shell CSP elsewhere', () => {
    const frame = responseHeaders(
      {
        url: 'strukt-editor://onyggxzr/index.html',
        responseHeaders: { 'Content-Security-Policy': ['frame'] },
      },
      { rehPort: 53000 },
    );
    expect(frame['Content-Security-Policy']).toEqual(['frame']);

    const font = responseHeaders(
      {
        url: 'http://127.0.0.1:53000/stable-x/vscode-remote-resource?path=a',
        frameUrl: 'strukt-editor://onyggxzr/index.html',
      },
      { rehPort: 53000 },
    );
    expect(font['Access-Control-Allow-Origin']).toEqual(['strukt-editor://onyggxzr']);
    expect(font['Content-Security-Policy']).toBeUndefined();

    const otherPort = responseHeaders(
      { url: 'http://127.0.0.1:9999/x', frameUrl: 'strukt-editor://onyggxzr/index.html' },
      { rehPort: 53000 },
    );
    expect(otherPort['Access-Control-Allow-Origin']).toBeUndefined();

    const notAFrame = responseHeaders(
      { url: 'http://127.0.0.1:53000/x', frameUrl: 'https://evil.example/' },
      { rehPort: 53000 },
    );
    expect(notAFrame['Access-Control-Allow-Origin']).toBeUndefined();

    const shell = responseHeaders({ url: 'file:///app/index.html' }, { rehPort: null });
    expect(shell['Content-Security-Policy']).toEqual([contentSecurityPolicy()]);
  });

  it('lets only the shell embed a frame', () => {
    expect(shellAncestor()).toBe('file:');
    expect(shellAncestor('http://localhost:5173/')).toBe('http://localhost:5173');
    expect(editorFrameCsp(53000)).toContain('frame-ancestors file:');
  });

  it('allows clipboard access to editor frames only', () => {
    expect(isAllowedPermission('clipboard-read', 'strukt-editor://onyggxzr/index.html')).toBe(true);
    expect(isAllowedPermission('clipboard-sanitized-write', 'strukt-editor://onyggxzr/')).toBe(true);
    expect(isAllowedPermission('clipboard-read', 'file:///app/index.html')).toBe(false);
    expect(isAllowedPermission('media', 'strukt-editor://onyggxzr/')).toBe(false);
    expect(isAllowedPermission('clipboard-read', undefined)).toBe(false);
  });
});

describe('the login Keychain', () => {
  // A test build asks the Keychain for Chromium's key, and with no one to answer the editor's
  // WebSocket never opened (packaged e2e, November 2026). Only the default data folder may ask.
  it('is used only by the default data folder', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'strukt-keychain-'));
    try {
      const home = path.join(dir, 'home');
      expect(usesLoginKeychain(home, home)).toBe(true);
      expect(usesLoginKeychain(`${home}/`, home)).toBe(true);
      expect(usesLoginKeychain(path.join(dir, 'strukt-e2e-editor'), home)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
