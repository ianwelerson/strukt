import { createHash } from 'node:crypto';
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  bundleOf,
  checkBundle,
  cleanLeftovers,
  createSelfInstaller,
  downloadUpdate,
  nodeSwapFs,
  plistStrings,
  swapBundle,
  swapNames,
  whyCantReplace,
  type Run,
  type SwapFs,
} from './selfUpdate';

const ORIGIN = 'https://downloads.strukt.app';
const ID = 'dev.strukt.app';
const sha = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'strukt-selfupdate-test-'));
});
afterEach(() => {
  // Undo any read-only folder a test made, then remove everything.
  for (const d of [dir, path.join(dir, 'ro')]) if (existsSync(d)) chmodSync(d, 0o755);
  rmSync(dir, { recursive: true, force: true });
});

const plist = (keys: Record<string, string>, nested = '') => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
${nested}
${Object.entries(keys)
  .map(([k, v]) => `  <key>${k}</key>\n  <string>${v}</string>`)
  .join('\n')}
  <key>LSRequiresNativeExecution</key>
  <true/>
</dict>
</plist>
`;

/** A small fake Strukt.app: Info.plist, a main binary, a framework with its usual links. */
function fakeApp(parent: string, version: string, id = ID, name = 'Strukt.app'): string {
  const app = path.join(parent, name);
  mkdirSync(path.join(app, 'Contents', 'MacOS'), { recursive: true });
  writeFileSync(
    path.join(app, 'Contents', 'Info.plist'),
    plist({ CFBundleIdentifier: id, CFBundleShortVersionString: version }),
  );
  writeFileSync(path.join(app, 'Contents', 'MacOS', path.basename(name, '.app')), `binary ${version}`);
  const fw = path.join(app, 'Contents', 'Frameworks', 'Electron Framework.framework');
  mkdirSync(path.join(fw, 'Versions', 'A'), { recursive: true });
  writeFileSync(path.join(fw, 'Versions', 'A', 'Electron Framework'), 'fw');
  symlinkSync('A', path.join(fw, 'Versions', 'Current'));
  symlinkSync('Versions/Current/Electron Framework', path.join(fw, 'Electron Framework'));
  const engine = path.join(app, 'Contents', 'Frameworks', 'Strukt Engine.app', 'Contents', 'MacOS');
  mkdirSync(engine, { recursive: true });
  writeFileSync(path.join(engine, 'Strukt Engine'), `engine ${version}`);
  return app;
}

const okRun: Run = async () => '';

describe('where the app runs', () => {
  it('finds the bundle from the running binary', () => {
    expect(bundleOf('/Applications/Strukt.app/Contents/MacOS/Strukt')).toBe('/Applications/Strukt.app');
    expect(bundleOf('/usr/local/bin/node')).toBeNull();
  });

  it('can replace itself in a folder it can write', () => {
    const app = fakeApp(dir, '1.0.0');
    expect(whyCantReplace(app)).toBeNull();
  });

  it('is translocated under AppTranslocation', () => {
    const p = '/private/var/folders/ab/xyz/T/AppTranslocation/1234-5678/d/Strukt.app';
    expect(whyCantReplace(p, () => true)).toBe('translocated');
  });

  it('runs from the mounted disk image', () => {
    expect(whyCantReplace('/Volumes/Strukt 0.9.0/Strukt.app', () => false)).toBe('disk-image');
    // An external drive it can write is fine.
    expect(whyCantReplace('/Volumes/Work/Strukt.app', () => true)).toBeNull();
  });

  it("is read-only in a folder it can't write", () => {
    const ro = path.join(dir, 'ro');
    mkdirSync(ro);
    const app = fakeApp(ro, '1.0.0');
    chmodSync(ro, 0o555);
    const root = process.getuid?.() === 0;
    expect(whyCantReplace(app)).toBe(root ? null : 'read-only');
    expect(whyCantReplace(app, (d) => d !== ro)).toBe('read-only');
    expect(whyCantReplace(null)).toBe('read-only');
  });
});

/** A fetch that answers from a table of URLs. */
function fakeFetch(routes: Record<string, () => Response>) {
  const seen: { url: string; redirect: string | undefined }[] = [];
  const f = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    seen.push({ url, redirect: init?.redirect });
    const route = routes[url];
    return route ? route() : new Response('missing', { status: 404 });
  }) as typeof fetch;
  return { fetch: f, seen };
}

describe('the download', () => {
  const zip = Buffer.from('a zip of the new app');
  const url = `${ORIGIN}/releases/1.0.0/Strukt-darwin-arm64-1.0.0.zip`;
  const get = (over: Partial<Parameters<typeof downloadUpdate>[0]> = {}) =>
    downloadUpdate({ url, origin: ORIGIN, dest: path.join(dir, 'u.zip'), sha256: sha(zip), ...over });

  it('saves a ZIP that matches its SHA-256, following no redirect by itself', async () => {
    const { fetch, seen } = fakeFetch({ [url]: () => new Response(zip) });
    await get({ fetch, size: zip.length });
    expect(readFileSync(path.join(dir, 'u.zip'))).toEqual(zip);
    expect(seen).toEqual([{ url, redirect: 'manual' }]);
  });

  it('refuses a hash mismatch and removes the file', async () => {
    const { fetch } = fakeFetch({ [url]: () => new Response('something else') });
    await expect(get({ fetch })).rejects.toThrow("The download doesn't match its checksum.");
    expect(existsSync(path.join(dir, 'u.zip'))).toBe(false);
  });

  it('follows a redirect on the same site and refuses one to another host', async () => {
    const moved = `${ORIGIN}/elsewhere.zip`;
    const ok = fakeFetch({
      [url]: () => new Response(null, { status: 302, headers: { location: '/elsewhere.zip' } }),
      [moved]: () => new Response(zip),
    });
    await get({ fetch: ok.fetch });
    expect(ok.seen.map((s) => s.url)).toEqual([url, moved]);

    rmSync(path.join(dir, 'u.zip'));
    const away = fakeFetch({
      [url]: () =>
        new Response(null, {
          status: 301,
          headers: { location: 'https://downloads.strukt.app.evil.example/x' },
        }),
    });
    await expect(get({ fetch: away.fetch })).rejects.toThrow('The download is not on the update site.');
    expect(away.seen).toHaveLength(1);
    await expect(get({ url: 'https://elsewhere.example/x.zip' })).rejects.toThrow(/not on the update site/);
    await expect(get({ url: `http://downloads.strukt.app/x.zip` })).rejects.toThrow(/not on the update site/);
  });

  it('caps the size, from the header and while it streams', async () => {
    const big = fakeFetch({
      [url]: () => new Response(zip, { headers: { 'content-length': String(zip.length) } }),
    });
    await expect(get({ fetch: big.fetch, maxBytes: 5 })).rejects.toThrow(/bigger than the update/);
    const stream = fakeFetch({
      [url]: () =>
        new Response(
          new ReadableStream({
            start(c) {
              for (let i = 0; i < 4; i++) c.enqueue(new Uint8Array(4));
              c.close();
            },
          }),
        ),
    });
    await expect(get({ fetch: stream.fetch, maxBytes: 10 })).rejects.toThrow(/bigger than the update/);
    expect(existsSync(path.join(dir, 'u.zip'))).toBe(false);
    // The feed's size is the cap too.
    const sized = fakeFetch({ [url]: () => new Response(zip) });
    await expect(get({ fetch: sized.fetch, size: zip.length - 1 })).rejects.toThrow(/bigger/);
  });

  it('refuses an error answer', async () => {
    const { fetch } = fakeFetch({ [url]: () => new Response('no', { status: 503 }) });
    await expect(get({ fetch })).rejects.toThrow('The update site answered 503.');
  });
});

describe('the app inside', () => {
  const expectFor = (version: string) => ({ id: ID, version, name: 'Strukt.app' });

  it('reads only the top-level keys of Info.plist', () => {
    const xml = plist(
      { CFBundleIdentifier: ID, CFBundleShortVersionString: '1.0.0 &amp; more' },
      '  <key>CFBundleURLTypes</key>\n  <array><dict><key>CFBundleIdentifier</key><string>evil</string></dict></array>',
    );
    expect(plistStrings(xml)).toMatchObject({
      CFBundleIdentifier: ID,
      CFBundleShortVersionString: '1.0.0 & more',
    });
    expect(() => plistStrings('bplist00…')).toThrow(/can't be read/);
  });

  it('passes one Strukt.app with this id, the offered version and a valid signature', async () => {
    const out = path.join(dir, 'out');
    mkdirSync(out);
    fakeApp(out, '1.0.0');
    const calls: string[][] = [];
    const run: Run = async (file, args) => (calls.push([file, ...args]), '');
    expect(await checkBundle(out, expectFor('1.0.0'), run)).toBe(path.join(out, 'Strukt.app'));
    expect(calls).toEqual([
      ['/usr/bin/codesign', '--verify', '--deep', '--strict', path.join(out, 'Strukt.app')],
    ]);
  });

  it('fails anything else', async () => {
    const out = path.join(dir, 'out');
    mkdirSync(out);
    const app = fakeApp(out, '1.0.0');
    await expect(checkBundle(out, expectFor('1.0.1'), okRun)).rejects.toThrow(
      'The download is version 1.0.0, not 1.0.1.',
    );
    await expect(checkBundle(out, { ...expectFor('1.0.0'), id: 'dev.other' }, okRun)).rejects.toThrow(
      'The download is a different app.',
    );
    await expect(
      checkBundle(out, expectFor('1.0.0'), async () => {
        throw new Error('a sealed resource is missing or invalid');
      }),
    ).rejects.toThrow("The new app's signature is broken.");

    fakeApp(out, '1.0.0', ID, 'Other.app');
    await expect(checkBundle(out, expectFor('1.0.0'), okRun)).rejects.toThrow(/should hold only Strukt.app/);
    rmSync(path.join(out, 'Other.app'), { recursive: true });

    rmSync(path.join(app, 'Contents', 'MacOS', 'Strukt'));
    await expect(checkBundle(out, expectFor('1.0.0'), okRun)).rejects.toThrow(/no program to run/);

    const empty = path.join(dir, 'empty');
    mkdirSync(empty);
    await expect(checkBundle(empty, expectFor('1.0.0'), okRun)).rejects.toThrow(/should hold only/);
  });

  it('fails a symlink that leads out of the bundle', async () => {
    for (const [name, target] of [
      ['abs', '/etc/passwd'],
      ['up', '../../../outside'],
      ['sneaky', 'MacOS/../../../x'],
    ] as const) {
      const out = path.join(dir, `out-${name}`);
      mkdirSync(out);
      const app = fakeApp(out, '1.0.0');
      symlinkSync(target, path.join(app, 'Contents', name));
      await expect(checkBundle(out, expectFor('1.0.0'), okRun)).rejects.toThrow(
        /link that points outside it/,
      );
    }
    // Through a link to a folder outside, even when the written path looks inside.
    const out = path.join(dir, 'out-dir');
    mkdirSync(out);
    const app = fakeApp(out, '1.0.0');
    mkdirSync(path.join(dir, 'elsewhere'));
    symlinkSync(path.join(dir, 'elsewhere'), path.join(app, 'Contents', 'away'));
    await expect(checkBundle(out, expectFor('1.0.0'), okRun)).rejects.toThrow(
      /outside it \(Contents\/away\)/,
    );
  });
});

/** The swap's file operations, with one of them failing on its nth call. */
function failingFs(op: keyof SwapFs, nth: number, code = 'EACCES'): SwapFs {
  let n = 0;
  const fail = () => {
    if (++n === nth) throw Object.assign(new Error(`${code}: failed`), { code });
  };
  return {
    rename: (a, b) => (op === 'rename' && fail(), nodeSwapFs.rename(a, b)),
    remove: (a) => (op === 'remove' && fail(), nodeSwapFs.remove(a)),
    copy: (a, b) => (op === 'copy' && fail(), cpSync(a, b, { recursive: true, verbatimSymlinks: true })),
  };
}

describe('the swap', () => {
  const setup = () => {
    const apps = path.join(dir, 'Applications');
    mkdirSync(apps);
    const current = fakeApp(apps, '1.0.0');
    const temp = path.join(dir, 'temp');
    mkdirSync(temp);
    const staged = fakeApp(temp, '1.1.0');
    return { apps, current, staged };
  };
  const binary = (app: string) => readFileSync(path.join(app, 'Contents', 'MacOS', 'Strukt'), 'utf8');

  it('moves the new app in and the old one out, leaving nothing behind', () => {
    const { apps, current, staged } = setup();
    swapBundle(current, staged, nodeSwapFs, '1');
    expect(binary(current)).toBe('binary 1.1.0');
    // The engine helper is the new one, at the same place.
    expect(
      readFileSync(
        path.join(
          current,
          'Contents',
          'Frameworks',
          'Strukt Engine.app',
          'Contents',
          'MacOS',
          'Strukt Engine',
        ),
        'utf8',
      ),
    ).toBe('engine 1.1.0');
    expect(readdirSync(apps)).toEqual(['Strukt.app']);
    expect(existsSync(staged)).toBe(false);
  });

  it('puts the old app back when the new one cannot be renamed in', () => {
    const { apps, current, staged } = setup();
    // Third rename: incoming → Strukt.app.
    expect(() => swapBundle(current, staged, failingFs('rename', 3), '1')).toThrow(/EACCES/);
    expect(binary(current)).toBe('binary 1.0.0');
    expect(readdirSync(apps)).toEqual(['Strukt.app']);
  });

  it('leaves the old app alone when it cannot be moved away', () => {
    const { apps, current, staged } = setup();
    expect(() => swapBundle(current, staged, failingFs('rename', 2), '1')).toThrow(/EACCES/);
    expect(binary(current)).toBe('binary 1.0.0');
    expect(readdirSync(apps)).toEqual(['Strukt.app']);
  });

  it('copies across volumes, and cleans up a copy that failed', () => {
    const { apps, current, staged } = setup();
    expect(() => swapBundle(current, staged, failingFs('rename', 1, 'EXDEV'), '1')).not.toThrow();
    expect(binary(current)).toBe('binary 1.1.0');
    expect(readdirSync(apps)).toEqual(['Strukt.app']);

    mkdirSync(path.join(dir, 'temp2'));
    const again = fakeApp(path.join(dir, 'temp2'), '1.2.0');
    const fs: SwapFs = {
      ...failingFs('rename', 1, 'EXDEV'),
      copy: () => {
        mkdirSync(swapNames(current, '2').incoming);
        throw new Error('disk full');
      },
    };
    expect(() => swapBundle(current, again, fs, '2')).toThrow('disk full');
    expect(binary(current)).toBe('binary 1.1.0');
    expect(readdirSync(apps)).toEqual(['Strukt.app']);
  });

  it('keeps the new app when only removing the old one fails, and a later launch removes it', () => {
    const { apps, current, staged } = setup();
    // remove calls: incoming, outgoing (before), then the old app.
    swapBundle(current, staged, failingFs('remove', 3), '7');
    expect(binary(current)).toBe('binary 1.1.0');
    expect(readdirSync(apps).sort()).toEqual(['.Strukt.app.outgoing-7', 'Strukt.app']);
    expect(cleanLeftovers(current)).toEqual(['.Strukt.app.outgoing-7']);
    expect(readdirSync(apps)).toEqual(['Strukt.app']);
    // Nothing else next to the app is touched.
    writeFileSync(path.join(apps, '.Strukt.app.notes'), 'x');
    expect(cleanLeftovers(current)).toEqual([]);
  });
});

describe('the installer', () => {
  /** A ZIP stand-in: `ditto -x -k` copies the fake app it names into the output folder. */
  function setup(version: string, opts: { id?: string } = {}) {
    const apps = path.join(dir, 'Applications');
    mkdirSync(apps);
    const bundle = fakeApp(apps, '1.0.0');
    const src = path.join(dir, 'build');
    mkdirSync(src);
    fakeApp(src, version, opts.id);
    const zip = Buffer.from(`zip of ${version}`);
    const url = `${ORIGIN}/releases/${version}/Strukt-darwin-arm64-${version}.zip`;
    const { fetch } = fakeFetch({ [url]: () => new Response(zip) });
    const calls: string[][] = [];
    const run: Run = async (file, args) => {
      calls.push([file, ...args]);
      if (file === '/usr/bin/ditto') cpSync(src, args[3]!, { recursive: true, verbatimSymlinks: true });
      return '';
    };
    const temp = path.join(dir, 'tmp');
    mkdirSync(temp);
    const installer = createSelfInstaller({ bundle, origin: ORIGIN, fetch, run, tempRoot: temp });
    return { installer, bundle, url, zip, calls, temp, apps };
  }

  it('downloads, unzips, checks, then swaps in the new app and clears quarantine', async () => {
    const { installer, bundle, url, zip, calls, temp } = setup('1.1.0');
    await installer.prepare({ version: '1.1.0', url, sha256: sha(zip), size: zip.length });
    expect(installer.ready()).toBe('1.1.0');
    expect(calls.map((c) => c[0])).toEqual(['/usr/bin/ditto', '/usr/bin/codesign']);
    expect(calls[0]!.slice(1, 3)).toEqual(['-x', '-k']);
    // The temp folder is private.
    const [folder] = readdirSync(temp);
    expect(folder).toMatch(/^strukt-update-/);
    await installer.install();
    expect(calls.at(-1)!.slice(0, 4)).toEqual(['/usr/bin/xattr', '-d', '-r', 'com.apple.quarantine']);
    expect(readFileSync(path.join(bundle, 'Contents', 'MacOS', 'Strukt'), 'utf8')).toBe('binary 1.1.0');
    expect(readdirSync(temp)).toEqual([]);
  });

  it('refuses a hash mismatch and keeps nothing', async () => {
    const { installer, url, temp } = setup('1.1.0');
    await expect(installer.prepare({ version: '1.1.0', url, sha256: sha('other') })).rejects.toThrow(
      /match its checksum/,
    );
    expect(installer.ready()).toBeNull();
    expect(readdirSync(temp)).toEqual([]);
    await expect(installer.install()).rejects.toThrow('No update is ready.');
  });

  it('refuses an app that is not the offered version or not this app', async () => {
    const a = setup('1.1.0');
    await expect(a.installer.prepare({ version: '1.2.0', url: a.url, sha256: sha(a.zip) })).rejects.toThrow(
      /version 1.1.0, not 1.2.0/,
    );
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir);
    const b = setup('1.1.0', { id: 'dev.someone.else' });
    await expect(b.installer.prepare({ version: '1.1.0', url: b.url, sha256: sha(b.zip) })).rejects.toThrow(
      /different app/,
    );
    expect(readdirSync(b.temp)).toEqual([]);
  });

  it('restores the running app when the swap fails', async () => {
    const { bundle, url, zip, apps } = setup('1.1.0');
    const temp = path.join(dir, 'tmp');
    const src = path.join(dir, 'build');
    const installer = createSelfInstaller({
      bundle,
      origin: ORIGIN,
      fetch: fakeFetch({ [url]: () => new Response(zip) }).fetch,
      run: async (file, args) => {
        if (file === '/usr/bin/ditto') cpSync(src, args[3]!, { recursive: true, verbatimSymlinks: true });
        return '';
      },
      tempRoot: temp,
      fs: failingFs('rename', 3),
    });
    await installer.prepare({ version: '1.1.0', url, sha256: sha(zip) });
    await expect(installer.install()).rejects.toThrow(/EACCES/);
    expect(readFileSync(path.join(bundle, 'Contents', 'MacOS', 'Strukt'), 'utf8')).toBe('binary 1.0.0');
    expect(readdirSync(apps)).toEqual(['Strukt.app']);
    expect(readdirSync(temp)).toEqual([]);
  });
});
