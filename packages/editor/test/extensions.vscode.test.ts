/**
 * Extensions and snippets in a VS Code import against VS Code's scenarios.
 *
 * Ported from VS Code 1.142.0 (commit d956e8a6ac5d904486557eea07e1d6bd62a4d36f), adapted to
 * Strukt's import:
 * - src/vs/platform/extensionManagement/test/common/extensionManagement.test.ts (the
 *   identifier pattern, extension keys `publisher.name-version[-platform]`)
 * - src/vs/platform/extensionManagement/test/node/extensionsScannerService.test.ts (several
 *   versions of one extension, ids in any case)
 * - src/vs/platform/extensionManagement/node/extensionManagementService.ts behavior: folders
 *   listed in `.obsolete` or renamed to `*.vsctmp` are uninstalled, not installed
 * - src/vs/workbench/contrib/snippets/browser/commands/configureSnippets.ts (a global snippets
 *   file takes any valid file name) and snippetsService.test.ts (#61296: emoji in snippets)
 * No test reaches the network: Open VSX answers come from a stubbed `fetch`.
 */
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createUserDataStore } from '../src/userData';
import { isExtensionId, openVsxLookup, readVsCodeExtensions, readVsCodeSetup } from '../src/vscodeImport';
import { parseUserData } from '../src/workbench';

const tmp = () => mkdtempSync(join(tmpdir(), 'strukt-vscode-ext-'));

/** An extensions folder holding these folders (and files, when given content). */
function extensionsDir(entries: string[], files: Record<string, string> = {}): string {
  const dir = tmp();
  for (const name of entries) mkdirSync(join(dir, name));
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
  return dir;
}

describe('extension ids (VS Code identifier pattern)', () => {
  it('takes what VS Code takes, in any case', () => {
    for (const id of [
      'publisher.name',
      'publiSher.name',
      'publisher.Name',
      'PUBLISHER.NAME',
      'PUBLISHEr.NAMe',
      'PUBLISHEr.N-AMe',
      'PUB-LISHEr.NAMe',
      'PUB-LISHEr.N-AMe',
      'PUBLISH12Er90.N-A54Me123',
      '111PUBLISH12Er90.N-1111A54Me123',
    ])
      expect(isExtensionId(id.toLowerCase()), id).toBe(true);
  });

  it('refuses what VS Code refuses', () => {
    for (const id of [
      'publishername',
      '-publisher.name',
      'publisher.-name',
      '-publisher.-name',
      'publ_isher.name',
      'publisher._name',
      'ms-vscode',
    ])
      expect(isExtensionId(id.toLowerCase()), id).toBe(false);
  });

  it('reads one extension once, whatever the case of its id', () => {
    const dir = extensionsDir([], {
      'extensions.json': JSON.stringify([
        { identifier: { id: 'MS-Python.Python' }, version: '2024.1.0' },
        { identifier: { id: 'ms-python.python' }, version: '2024.1.0' },
      ]),
    });
    expect(readVsCodeExtensions(dir)).toEqual([{ id: 'ms-python.python', version: '2024.1.0' }]);
  });
});

describe('extension folders (VS Code extension keys)', () => {
  it('reads `publisher.name-version` with and without a target platform', () => {
    const dir = extensionsDir([
      'pub.extension-name-1.0.1',
      'pub.other-2.3.4-win32-x64',
      'pub.mac-0.1.0-darwin-arm64',
      'pub.pi-1.0.0-linux-armhf',
      'pub.alpine-1.0.0-alpine-x64',
      'pub.any-1.0.0-universal',
    ]);
    expect(readVsCodeExtensions(dir)).toEqual([
      { id: 'pub.alpine', version: '1.0.0' },
      { id: 'pub.any', version: '1.0.0' },
      { id: 'pub.extension-name', version: '1.0.1' },
      { id: 'pub.mac', version: '0.1.0' },
      { id: 'pub.other', version: '2.3.4' },
      { id: 'pub.pi', version: '1.0.0' },
    ]);
  });

  it('skips folders that are no extension key', () => {
    const dir = extensionsDir([
      'pub.extension-name',
      'pub.extension-name@1.2.3',
      '.DS_Store',
      'node_modules',
    ]);
    expect(readVsCodeExtensions(dir)).toEqual([]);
  });

  it('skips extensions VS Code uninstalled but has not deleted yet', () => {
    const dir = extensionsDir(['pub.kept-1.0.0', 'pub.gone-1.0.0', 'pub.deleting-1.0.0.1a2b3c.vsctmp'], {
      '.obsolete': JSON.stringify({ 'pub.gone-1.0.0': true }),
    });
    expect(readVsCodeExtensions(dir)).toEqual([{ id: 'pub.kept', version: '1.0.0' }]);
  });

  it('takes the newest of several versions of one extension', () => {
    const dir = extensionsDir(['pub.ext-1.0.0', 'pub.ext-1.2.0', 'pub.ext-1.10.0', 'pub.ext-1.9.9']);
    expect(readVsCodeExtensions(dir)).toEqual([{ id: 'pub.ext', version: '1.10.0' }]);
  });
});

describe('Open VSX lookups', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });
  const answer = (status: number, body: unknown) =>
    vi.fn(async () => new Response(JSON.stringify(body), { status }));

  it('asks for the publisher and name, encoded', async () => {
    const fetch = answer(200, { version: '1.2.3', displayName: 'YAML' });
    vi.stubGlobal('fetch', fetch);
    expect(await openVsxLookup('redhat.vscode-yaml')).toEqual({
      found: true,
      version: '1.2.3',
      name: 'YAML',
    });
    expect(String((fetch.mock.calls[0] as unknown[])[0])).toMatch(/\/redhat\/vscode-yaml$/);
  });

  it('says not found, unknown or found without a display name', async () => {
    vi.stubGlobal('fetch', answer(404, { error: 'not found' }));
    expect(await openVsxLookup('pub.missing')).toEqual({ found: false });
    vi.stubGlobal('fetch', answer(500, {}));
    expect(await openVsxLookup('pub.down')).toBeNull();
    vi.stubGlobal('fetch', answer(200, { error: 'no version' }));
    expect(await openVsxLookup('pub.odd')).toEqual({ found: false });
    vi.stubGlobal('fetch', answer(200, { version: '1.0.0', displayName: '' }));
    expect(await openVsxLookup('pub.plain')).toEqual({ found: true, version: '1.0.0', name: 'pub.plain' });
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('fetch failed');
      }),
    );
    expect(await openVsxLookup('pub.offline')).toBeNull();
  });
});

describe('snippet files', () => {
  function setupWith(snippets: Record<string, string>) {
    const root = tmp();
    const dir = join(root, 'User', 'snippets');
    mkdirSync(dir, { recursive: true });
    for (const [name, text] of Object.entries(snippets)) writeFileSync(join(dir, name), text);
    return readVsCodeSetup({ userDir: join(root, 'User'), extensionsDir: join(root, 'extensions') });
  }

  it('carries snippet files byte for byte: comments, scopes, prefix lists and emoji', () => {
    const text =
      '{\n  // mine\n  "Log": {\n    "scope": "javascript,typescript",\n    "prefix": ["log", "cl"],\n' +
      '    "body": ["console.log($1);", "$0"],\n  },\n  "Smile": { "prefix": "smile", "body": "😀" },\n}\n';
    const setup = setupWith({ 'mine.code-snippets': text, 'typescript.json': '{}' });
    expect(setup.snippets).toEqual({ 'mine.code-snippets': text, 'typescript.json': '{}' });
    const store = createUserDataStore(tmp());
    store.writeSnippet('mine.code-snippets', text);
    expect(store.read().snippets['mine.code-snippets']).toBe(text);
  });

  it('carries only snippet files', () => {
    const setup = setupWith({ 'notes.txt': 'x', 'typescript.json': '{}', '.hidden.json': '{}' });
    expect(Object.keys(setup.snippets)).toEqual(['typescript.json']);
  });

  it('carries a global snippets file whatever you named it', () => {
    const names = ['My Snippets.code-snippets', 'react (hooks).code-snippets', 'café.code-snippets'];
    const setup = setupWith(Object.fromEntries(names.map((n) => [n, '{}'])));
    expect(Object.keys(setup.snippets).sort()).toEqual([...names].sort());
    const store = createUserDataStore(tmp());
    for (const name of names) store.writeSnippet(name, '{}');
    expect(Object.keys(store.read().snippets).sort()).toEqual([...names].sort());
    expect(
      parseUserData({ settings: '{}', keybindings: '[]', snippets: { [names[0]!]: '{}' } }),
    ).toBeDefined();
    // Still never a path.
    expect(() => store.writeSnippet('../x.code-snippets', '{}')).toThrow('snippet');
    expect(() => store.writeSnippet('a/b.json', '{}')).toThrow('snippet');
  });
});
