import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { copyFileSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { bundledArchive, currentArch, ensureReh, rehDir } from '../src/install';
import { EDITOR_PIN, OPEN_VSX } from '../src/pin';
import { checkInstall, patchProduct } from '../src/product';
import { fakeRehArchive, makeFakeReh } from './fake-reh';

const roots: string[] = [];
const newRoot = () => {
  const root = mkdtempSync(join(tmpdir(), 'strukt-editor-'));
  roots.push(root);
  return root;
};
afterEach(() => roots.splice(0));

describe('product.json', () => {
  it("sets the workbench's commit, Open VSX and no telemetry or updates", () => {
    const product = patchProduct({
      version: '1.143.17232',
      commit: 'c'.repeat(40),
      updateUrl: 'https://example.invalid',
      extensionsGallery: { serviceUrl: 'https://example.invalid' },
    });
    expect(product.commit).toBe(EDITOR_PIN.commit);
    expect(product.extensionsGallery).toEqual(OPEN_VSX);
    expect(product.updateUrl).toBeUndefined();
    expect(product.enableTelemetry).toBe(false);
    expect(product.version).toBe('1.143.17232');
  });

  it('checks the version, the commit and the files', () => {
    const root = newRoot();
    expect(checkInstall(join(root, 'missing'))).toMatchObject({
      ok: false,
      reason: expect.stringContaining('not installed'),
    });
    const dir = makeFakeReh(join(root, 'reh'), { version: '1.0.0', commit: EDITOR_PIN.commit });
    expect(checkInstall(dir)).toMatchObject({
      ok: false,
      reason: expect.stringContaining(EDITOR_PIN.reh.version),
    });
    writeFileSync(
      join(dir, 'product.json'),
      JSON.stringify({ version: EDITOR_PIN.reh.version, commit: 'x' }),
    );
    expect(checkInstall(dir)).toMatchObject({ ok: false, reason: expect.stringContaining('workbench') });
    writeFileSync(
      join(dir, 'product.json'),
      JSON.stringify({ version: EDITOR_PIN.reh.version, commit: EDITOR_PIN.commit }),
    );
    expect(checkInstall(dir)).toMatchObject({ ok: true, commit: EDITOR_PIN.commit });
    writeFileSync(join(dir, 'product.json'), '{not json');
    expect(checkInstall(dir)).toMatchObject({ ok: false, reason: expect.stringContaining("can't be read") });
  });
});

describe('ensureReh', () => {
  it('downloads, verifies, extracts and patches the pinned build once', async () => {
    const { pin, archive } = fakeRehArchive();
    const root = newRoot();
    const download = vi.fn(async (_url: string, file: string) => copyFileSync(archive, file));
    const first = await ensureReh({ root, arch: 'arm64', pin, download });
    expect(first.dir).toBe(rehDir(root, 'arm64', pin));
    expect(download).toHaveBeenCalledWith(pin.reh.builds.arm64.url, expect.any(String), expect.any(Function));
    const product = JSON.parse(readFileSync(join(first.dir, 'product.json'), 'utf8'));
    expect(product.commit).toBe(pin.commit);
    expect(product.extensionsGallery.serviceUrl).toBe(OPEN_VSX.serviceUrl);
    // The download is not kept and a second call does nothing.
    expect(existsSync(join(root, `${pin.reh.version}-arm64.tar.gz`))).toBe(false);
    await ensureReh({ root, arch: 'arm64', pin, download });
    expect(download).toHaveBeenCalledTimes(1);
  });

  it('refuses a download whose checksum does not match', async () => {
    const { pin, archive } = fakeRehArchive();
    const root = newRoot();
    const bad = {
      ...pin,
      reh: { ...pin.reh, builds: { ...pin.reh.builds, x64: { url: 'u', sha256: '0'.repeat(64) } } },
    };
    await expect(
      ensureReh({ root, arch: 'x64', pin: bad, download: async (_u, file) => copyFileSync(archive, file) }),
    ).rejects.toThrow('checksum');
    expect(existsSync(rehDir(root, 'x64', bad))).toBe(false);
    expect(existsSync(`${rehDir(root, 'x64', bad)}.partial`)).toBe(false);
  });

  it('says where to put the tarball by hand when it cannot download it', async () => {
    const { pin } = fakeRehArchive();
    const root = newRoot();
    const manualDir = join(root, 'archives');
    await expect(
      ensureReh({
        root,
        arch: 'arm64',
        pin,
        manualDir,
        download: () => Promise.reject(new Error('offline')),
      }),
    ).rejects.toThrow(
      `Strukt couldn't download the editor server (offline). Download ${pin.reh.builds.arm64.url} on any connection and put it in ${manualDir}, then open the editor again.`,
    );
    expect(existsSync(manualDir)).toBe(true);
  });

  it('fails release packaging when the tarball is missing', () => {
    const script = fileURLToPath(new URL('../scripts/fetch-reh.mjs', import.meta.url));
    const there = bundledArchive('x64') !== undefined;
    const r = spawnSync(process.execPath, [script, '--arch=x64', '--require'], {
      env: { ...process.env, STRUKT_SKIP_EDITOR_FETCH: '1', STRUKT_EDITOR_SERVER_DIR: '' },
      encoding: 'utf8',
    });
    if (there) expect(r.status).toBe(0);
    else {
      expect(r.status).toBe(1);
      expect(r.stderr).toContain('the x64 tarball is missing');
    }
  });

  it('installs from a bundled archive without downloading', async () => {
    const { pin, archive } = fakeRehArchive();
    const root = newRoot();
    const result = await ensureReh({
      root,
      arch: 'arm64',
      pin,
      archive,
      download: () => Promise.reject(new Error('no')),
    });
    expect(result.ok).toBe(true);
    expect(existsSync(archive)).toBe(true);
  });

  it('reports the download and the install as it goes', async () => {
    const { pin, archive } = fakeRehArchive();
    const root = newRoot();
    const seen: [string, number | null][] = [];
    await ensureReh({
      root,
      arch: 'arm64',
      pin,
      download: async (_url, file, onProgress) => {
        onProgress?.(0.5);
        copyFileSync(archive, file);
        onProgress?.(1);
      },
      onProgress: (phase, done) => seen.push([phase, done]),
    });
    expect(seen).toEqual([
      ['downloading', 0],
      ['downloading', 0.5],
      ['downloading', 1],
      ['installing', null],
    ]);
  });

  it('finds the tarball shipped with the app or fetched at install', () => {
    const { pin, archive } = fakeRehArchive();
    const name = pin.reh.builds.arm64.url.split('/').pop()!;
    const dir = newRoot();
    expect(bundledArchive('arm64', pin, [undefined, dir])).toBeUndefined();
    copyFileSync(archive, join(dir, name));
    expect(bundledArchive('arm64', pin, [undefined, dir])).toBe(join(dir, name));
  });

  it('knows the Mac architectures only', () => {
    expect(currentArch('arm64')).toBe('arm64');
    expect(currentArch('x64')).toBe('x64');
    expect(() => currentArch('ia32')).toThrow('ia32');
  });
});
