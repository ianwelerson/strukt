import { describe, expect, it } from 'vitest';
import {
  frameCsp,
  frameHash,
  frameHost,
  frameOrigin,
  frameSpaceId,
  frameUrl,
  isInsideFolder,
  parseConfigMessage,
  parseInitialTheme,
  parseFrameConfig,
  parseTerminalEnv,
  rehTokenFile,
  workspaceUri,
  type FrameConfig,
} from '../src/frame';

const config: FrameConfig = {
  spaceId: 'sp_1',
  remoteAuthority: '127.0.0.1:53000',
  connectionToken: 'abcdefghijklmnopqrstuvwx',
  folder: '/Users/me/spaces/fix login',
};

describe('frame config', () => {
  it('round-trips through the URL fragment', () => {
    expect(parseFrameConfig(frameHash(config))).toEqual(config);
    const withCommit = { ...config, commit: 'd956e8a6ac5d904486557eea07e1d6bd62a4d36f' };
    expect(parseFrameConfig(frameHash(withCommit))).toEqual(withCommit);
  });

  it('accepts only a loopback server', () => {
    expect(() => parseFrameConfig(frameHash({ ...config, remoteAuthority: 'example.com:443' }))).toThrow(
      '127.0.0.1',
    );
    expect(() => parseFrameConfig(frameHash({ ...config, remoteAuthority: '0.0.0.0:53000' }))).toThrow();
  });

  it('needs a token, a space id and an absolute folder', () => {
    expect(() => parseFrameConfig(frameHash({ ...config, connectionToken: 'short' }))).toThrow('token');
    expect(() => parseFrameConfig(frameHash({ ...config, spaceId: '../x' }))).toThrow('space');
    expect(() => parseFrameConfig(frameHash({ ...config, folder: 'relative/path' }))).toThrow('absolute');
    expect(() => parseFrameConfig(frameHash({ ...config, commit: 'nope' }))).toThrow('commit');
  });

  it('takes a background color only when it is one', () => {
    const message = (background: unknown) => ({
      type: 'strukt-editor-config',
      config: { ...config, background },
    });
    expect(parseConfigMessage(message('#16191d'))?.background).toBe('#16191d');
    expect(parseConfigMessage(message('red; background: url(x)'))).not.toHaveProperty('background');
  });

  it('takes the connection from a config message and nothing else', () => {
    expect(parseConfigMessage({ type: 'strukt-editor-config', config })).toEqual(config);
    const withCommit = { ...config, commit: 'd956e8a6ac5d904486557eea07e1d6bd62a4d36f' };
    expect(parseConfigMessage({ type: 'strukt-editor-config', config: withCommit })).toEqual(withCommit);
    // The space's title and branch name its repository in Source Control; odd ones are left out.
    const named = { ...config, title: 'Project config', branch: 'strukt/config' };
    expect(parseConfigMessage({ type: 'strukt-editor-config', config: named })).toEqual(named);
    const odd = parseConfigMessage({
      type: 'strukt-editor-config',
      config: { ...config, title: 'a\nb', branch: 'x'.repeat(201) },
    });
    expect(odd).toEqual(config);
    expect(parseConfigMessage({ type: 'strukt-editor-theme', config })).toBeUndefined();
    expect(parseConfigMessage({ type: 'strukt-editor-config' })).toBeUndefined();
    expect(parseConfigMessage('strukt-editor-config')).toBeUndefined();
    expect(parseConfigMessage(null)).toBeUndefined();
    for (const bad of [
      { remoteAuthority: 'example.com:443' },
      { connectionToken: 'short' },
      { connectionToken: 42 },
      { folder: 'relative' },
      { commit: 'nope' },
      { commit: 7 },
    ]) {
      expect(
        parseConfigMessage({ type: 'strukt-editor-config', config: { ...config, ...bad } }),
      ).toBeUndefined();
    }
  });

  it("passes the space's terminal environment, plain names and values only", () => {
    const env = { STRUKT_SPACE_ID: 'sp_1', STRUKT_PROCESS: 'terminal', PORT: '40100' };
    expect(
      parseConfigMessage({ type: 'strukt-editor-config', config: { ...config, terminalEnv: env } }),
    ).toEqual({ ...config, terminalEnv: env });
    expect(
      parseTerminalEnv({
        PORT: '40100',
        lower: 'x',
        'BAD-NAME': 'x',
        NEWLINE: 'a\nexport X=1',
        NUMBER: 4,
        LONG: 'x'.repeat(201),
      }),
    ).toEqual({ PORT: '40100' });
    expect(parseTerminalEnv(['PORT'])).toBeUndefined();
    expect(parseTerminalEnv({ lower: 'x' })).toBeUndefined();
    const many = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`V${i}`, String(i)]));
    expect(Object.keys(parseTerminalEnv(many)!)).toHaveLength(16);
  });

  it('builds the remote workspace URI with an encoded path', () => {
    expect(workspaceUri(config)).toBe('vscode-remote://127.0.0.1:53000/Users/me/spaces/fix%20login');
  });

  it('only opens paths inside the space folder', () => {
    expect(isInsideFolder('/a/b', '/a/b')).toBe(true);
    expect(isInsideFolder('/a/b', '/a/b/c.ts')).toBe(true);
    expect(isInsideFolder('/a/b/', '/a/b/c.ts')).toBe(true);
    expect(isInsideFolder('/a/b', '/a/bc/d.ts')).toBe(false);
    expect(isInsideFolder('/a/b', '/a/b/../c/d.ts')).toBe(false);
    expect(isInsideFolder('/a/b', 'a/b/c.ts')).toBe(false);
  });

  it('never gives two spaces the same origin, even when ids differ only in case or _ and -', () => {
    const ids = ['spc_ab', 'spc-ab', 'SPC_AB', 'spc_aB', 'Spc_ab', 'spc__ab', 'spc_a_b', 'spc-a-b'];
    const hosts = ids.map(frameHost);
    expect(new Set(hosts).size).toBe(ids.length);
    for (const h of hosts) expect(h).toMatch(/^[a-z2-7.]+$/);
    // The longest ids split into DNS-sized labels and still round-trip to their own origin.
    const long = `spc_${'Ab_-'.repeat(15)}`;
    const host = frameHost(long);
    expect(host.split('.').every((l) => l.length <= 63)).toBe(true);
    expect(frameOrigin(frameUrl(long))).toBe(`strukt-editor://${host}`);
    expect(frameHost(long.toLowerCase())).not.toBe(host);
  });

  it('gives every space its own origin', () => {
    // The exact id in base32: lowercase letters and digits only.
    expect(frameHost('sp_1')).toBe('onyf6mi');
    expect(frameHost('spc_0KZ4m2')).toMatch(/^[a-z2-7]+$/);
    expect(() => frameHost('a/b')).toThrow();
    const url = frameUrl(config.spaceId);
    expect(url).toBe('strukt-editor://onyf6mi/index.html#spaceId=sp_1');
    // The URL carries nothing secret: the connection is posted to the frame after it loads.
    expect(url).not.toContain('connectionToken');
    expect(url).not.toContain('127.0.0.1');
    expect(frameSpaceId(url.slice(url.indexOf('#')))).toBe('sp_1');
    expect(frameSpaceId('#spaceId=../x')).toBeUndefined();
    expect(frameOrigin(url)).toBe('strukt-editor://onyf6mi');
    expect(frameOrigin('strukt-editor://onyf6mi')).toBe('strukt-editor://onyf6mi');
    // The old lowercased hosts are no frame origin any more.
    expect(frameOrigin('strukt-editor://sp-1/index.html')).toBeUndefined();
    expect(frameOrigin('https://example.com/')).toBeUndefined();
    expect(frameOrigin(undefined)).toBeUndefined();
    expect(frameOrigin('strukt-editor://Bad_Host/')).toBeUndefined();
  });

  it('has a strict CSP that reaches only the local server and Open VSX', () => {
    const csp = frameCsp({ rehPort: 53000, ancestors: 'file:' });
    expect(csp).toContain("script-src 'self' 'wasm-unsafe-eval'");
    expect(csp).not.toMatch(/[ ]'unsafe-eval'/);
    expect(csp).toContain(
      "connect-src 'self' ws://127.0.0.1:53000 http://127.0.0.1:53000 https://open-vsx.org",
    );
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain('frame-ancestors file:');
    expect(frameCsp({ rehPort: null, ancestors: "'none'" })).not.toContain('127.0.0.1');
  });

  it('knows where the token file is', () => {
    expect(rehTokenFile('/h')).toBe('/h/editor/run/reh-token');
  });
});

describe('initial theme', () => {
  it('passes the theme a new workbench starts in, with only well-formed colors', () => {
    const message = {
      type: 'strukt-editor-config',
      config: {
        ...config,
        initialTheme: {
          type: 'dark',
          colors: { 'editor.background': '#16191d', 'bad key!': '#000000', 'sideBar.background': 'red' },
        },
      },
    };
    expect(parseConfigMessage(message)?.initialTheme).toEqual({
      type: 'dark',
      colors: { 'editor.background': '#16191d' },
    });
    expect(parseInitialTheme({ type: 'hcDark', colors: {} })).toBeUndefined();
    expect(parseConfigMessage({ ...message, config: { ...config, initialTheme: 'dark' } })).toEqual(config);
  });
});
