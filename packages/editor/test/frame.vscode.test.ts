/**
 * The editor frame's connection to the REH against VS Code's scenarios.
 *
 * Ported from VS Code 1.142.0 (commit d956e8a6ac5d904486557eea07e1d6bd62a4d36f), adapted to
 * Strukt's frame config (which accepts only a loopback REH with a per-start token):
 * - src/vs/server/test/node/serverConnectionToken.test.ts (the token's characters)
 * - src/vs/platform/remote/test/common/remoteHosts.test.ts (authorities, loopback hosts)
 * - src/vs/base/test/common/uri.test.ts (paths that need encoding survive a round trip)
 * - src/vs/base/test/common/resources.test.ts (isEqualOrParent and `..` traversal)
 */
import { newToken } from '@strukt/shared';
import { describe, expect, it } from 'vitest';
import { isInsideFolder, parseConfigMessage, validateFrameConfig, workspaceUri } from '../src/frame';

/** VS Code's server accepts a connection token made only of these. */
const VSCODE_TOKEN = /^[0-9A-Za-z_-]+$/;

const config = (over: Record<string, unknown>) => ({
  spaceId: 'sp_1',
  remoteAuthority: '127.0.0.1:53000',
  connectionToken: newToken(),
  folder: '/Users/me/spaces/one',
  ...over,
});
const valid = (over: Record<string, unknown>) => {
  const c = config(over);
  return validateFrameConfig((key) => (c as Record<string, unknown>)[key]);
};

describe('connection token (VS Code server)', () => {
  it('makes tokens the server takes, new on every start', () => {
    const tokens = Array.from({ length: 20 }, newToken);
    for (const token of tokens) {
      expect(token).toMatch(VSCODE_TOKEN);
      expect(() => valid({ connectionToken: token })).not.toThrow();
    }
    expect(new Set(tokens).size).toBe(tokens.length);
  });

  it('refuses tokens the server would refuse', () => {
    for (const token of [
      'invalid token here',
      'valid-token-but-long\n',
      'tok%en-0123456789',
      'tok/en-0123456789',
      '',
    ])
      expect(() => valid({ connectionToken: token }), JSON.stringify(token)).toThrow('token');
  });
});

describe('remote authority (VS Code remote hosts)', () => {
  it('takes the loopback IPv4 authority with a port', () => {
    expect(valid({ remoteAuthority: '127.0.0.1:8080' }).remoteAuthority).toBe('127.0.0.1:8080');
  });

  it('refuses any other host, a missing port and resolver authorities', () => {
    for (const authority of [
      'evil.com:8080',
      '192.168.0.1:8080',
      '10.0.0.1:8080',
      '[2001:0db8:85a3:0000:0000:8a2e:0370:7334]:8080',
      'localhost:8080',
      '127.0.0.1',
      '127.0.0.1:',
      'codespaces+aaaaa-aaaaa-aaaa-aaaaa-a111aa111',
      '127.0.0.1:8080@evil.com',
    ])
      expect(() => valid({ remoteAuthority: authority }), authority).toThrow('127.0.0.1');
  });

  it('takes a config message only when every part is valid', () => {
    expect(parseConfigMessage({ type: 'strukt-editor-config', config: config({}) })).toBeDefined();
    expect(
      parseConfigMessage({ type: 'strukt-editor-config', config: config({ remoteAuthority: 'evil.com:1' }) }),
    ).toBeUndefined();
  });
});

describe('workspace URI (VS Code URI)', () => {
  /** What the workbench reads back: the URI's path, decoded. */
  const pathOf = (uri: string) => decodeURIComponent(new URL(uri).pathname);

  it('keeps folders that need encoding intact', () => {
    for (const folder of [
      '/Users/me/spaces/fix login',
      '/Users/me/c#/proj',
      '/Users/me/what?/proj',
      '/Users/me/100%/proj',
      '/Users/me/Ärger/日本語',
      '/Users/me/[brackets]/{braces}',
      '/Users/me/a+b/@scope/pkg',
      '/Users/me/semi;colon/comma,here',
    ]) {
      const uri = workspaceUri({ remoteAuthority: '127.0.0.1:53000', folder });
      expect(uri.startsWith('vscode-remote://127.0.0.1:53000/')).toBe(true);
      expect(pathOf(uri), folder).toBe(folder);
    }
  });
});

describe('paths inside the space (VS Code isEqualOrParent)', () => {
  const root = '/home/user/projects';

  it('takes the folder itself and anything below it', () => {
    expect(isInsideFolder(root, root)).toBe(true);
    expect(isInsideFolder(root, `${root}/readme.md`)).toBe(true);
    expect(isInsideFolder(root, `${root}/nested/file.txt`)).toBe(true);
    expect(isInsideFolder(`${root}/`, `${root}/nested/file.txt`)).toBe(true);
  });

  it('refuses `..` traversal, siblings with the same prefix and relative paths', () => {
    expect(isInsideFolder(root, `${root}/../../../../tmp/folder`)).toBe(false);
    expect(isInsideFolder(root, `${root}/nested/../../outside.txt`)).toBe(false);
    expect(isInsideFolder(root, `${root}/./readme.md`)).toBe(false);
    expect(isInsideFolder(root, `${root}-evil/readme.md`)).toBe(false);
    expect(isInsideFolder(root, '/home/user')).toBe(false);
    expect(isInsideFolder(root, 'projects/readme.md')).toBe(false);
  });

  it('treats a backslash as part of a file name, as macOS does', () => {
    // On a POSIX path `..\outside.txt` is one odd file name inside the folder, not a step up.
    expect(isInsideFolder(root, `${root}/..\\outside.txt`)).toBe(true);
    expect(isInsideFolder(root, `${root}/../outside.txt`)).toBe(false);
  });
});
