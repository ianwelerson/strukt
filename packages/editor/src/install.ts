import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { checkInstall, patchInstall, type InstallCheck } from './product';
import { patchServer } from './serverPatches';
import { EDITOR_PIN, type EditorPin } from './pin';

const run = promisify(execFile);

export type RehArch = 'arm64' | 'x64';

/** Where a pinned REH lives under the editor folder: one folder per version and arch. */
export function rehDir(root: string, arch: RehArch, pin: EditorPin = EDITOR_PIN): string {
  return join(root, `vscodium-reh-${pin.reh.version}-${arch}`);
}

export function currentArch(arch: string = process.arch): RehArch {
  if (arch === 'arm64' || arch === 'x64') return arch;
  throw new Error(`The editor server has no build for ${arch}.`);
}

/** sha256 of a file, hex. */
export async function sha256File(file: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer);
  return hash.digest('hex');
}

/** Downloads `url` to `file`, reporting the share done (0 to 1) when the size is known. */
export type Download = (url: string, file: string, onProgress?: (done: number) => void) => Promise<void>;

export const httpDownload: Download = async (url, file, onProgress) => {
  const response = await fetch(url, { redirect: 'follow' });
  if (!response.ok || !response.body) throw new Error(`Download failed with HTTP ${response.status}.`);
  const total = Number(response.headers.get('content-length')) || 0;
  const chunks: Uint8Array[] = [];
  let received = 0;
  const reader = response.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    received += value.length;
    if (total) onProgress?.(Math.min(1, received / total));
  }
  writeFileSync(file, Buffer.concat(chunks));
};

/** Where the pinned tarball may already be: the app's resources, then the development copy. */
export function archiveDirs(): (string | undefined)[] {
  return [
    process.env.STRUKT_EDITOR_SERVER_DIR,
    // Development: fetched by `pnpm install` (packages/editor/scripts/fetch-reh.mjs).
    fileURLToPath(new URL('../editor-server', import.meta.url)),
  ];
}

/** Where an install can find the pinned tarball without downloading it. */
export function bundledArchive(
  arch: RehArch,
  pin: EditorPin = EDITOR_PIN,
  dirs: (string | undefined)[] = archiveDirs(),
): string | undefined {
  const name = pin.reh.builds[arch].url.split('/').pop()!;
  for (const dir of dirs) {
    if (dir && existsSync(join(dir, name))) return join(dir, name);
  }
  return undefined;
}

/** What an install is doing, for the editor's progress notice. */
export type InstallPhase = 'downloading' | 'installing';

export interface InstallOptions {
  /** The editor folder, e.g. `<strukt home>/editor`. */
  root: string;
  arch?: RehArch;
  pin?: EditorPin;
  download?: Download;
  /** A tarball already on disk (bundled with the app) instead of downloading. */
  archive?: string;
  /** Where you can put the tarball by hand when it can't be downloaded. Named in the error. */
  manualDir?: string;
  /** Called as the install moves on: the phase, and the download's share done (0 to 1). */
  onProgress?: (phase: InstallPhase, done: number | null) => void;
}

/**
 * Makes sure the pinned REH is installed and patched, downloading and verifying it when it
 * isn't. Safe to call on every start: an intact install returns at once.
 */
export async function ensureReh(options: InstallOptions): Promise<Extract<InstallCheck, { ok: true }>> {
  const pin = options.pin ?? EDITOR_PIN;
  const arch = options.arch ?? currentArch();
  const dir = rehDir(options.root, arch, pin);
  const existing = checkInstall(dir, pin);
  if (existing.ok) {
    // An install from before a fix gets it now.
    patchServer(dir);
    return existing;
  }

  const build = pin.reh.builds[arch];
  mkdirSync(options.root, { recursive: true });
  const partial = `${dir}.partial`;
  rmSync(partial, { recursive: true, force: true });
  mkdirSync(partial, { recursive: true });
  const archive = options.archive ?? join(options.root, `${pin.reh.version}-${arch}.tar.gz`);
  try {
    if (!options.archive) {
      options.onProgress?.('downloading', 0);
      try {
        await (options.download ?? httpDownload)(build.url, archive, (done) =>
          options.onProgress?.('downloading', done),
        );
      } catch (error) {
        const why = error instanceof Error ? error.message : String(error);
        if (options.manualDir) mkdirSync(options.manualDir, { recursive: true });
        throw new Error(
          options.manualDir
            ? `Strukt couldn't download the editor server (${why}). Download ${build.url} on any connection and put it in ${options.manualDir}, then open the editor again.`
            : `Strukt couldn't download the editor server (${why}).`,
          { cause: error },
        );
      }
    }
    options.onProgress?.('installing', null);
    const actual = await sha256File(archive);
    if (actual !== build.sha256) {
      throw new Error("The editor server download doesn't match its checksum, so it wasn't installed.");
    }
    await run('tar', ['--no-same-owner', '-xzf', archive, '-C', partial]);
    patchInstall(partial, pin);
    patchServer(partial);
    const check = checkInstall(partial, pin);
    if (!check.ok) throw new Error(check.reason);
    rmSync(dir, { recursive: true, force: true });
    renameSync(partial, dir);
  } finally {
    rmSync(partial, { recursive: true, force: true });
    if (!options.archive && existsSync(archive)) rmSync(archive, { force: true });
  }
  const installed = checkInstall(dir, pin);
  if (!installed.ok) throw new Error(installed.reason);
  return installed;
}
