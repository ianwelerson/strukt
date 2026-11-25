/**
 * Updates for unsigned test builds (ADR 0025). Squirrel.Mac only installs an update signed with
 * the same Developer ID as the running app, so an unsigned (ad hoc signed) build updates itself
 * here instead:
 *
 *   1. download the ZIP the feed names, from the feed's own origin only, with a size cap, and
 *      refuse it unless its SHA-256 is the feed's,
 *   2. unzip it with `ditto -x -k` into a private temp folder and check the app inside: one
 *      Strukt.app, this app's bundle id, the offered version, `codesign --verify --deep --strict`,
 *      and no symlink that points out of the bundle,
 *   3. on Restart to update, swap the bundles: the new one goes next to the old one, the old one
 *      is renamed away, the new one renamed in, then the old one removed. Any failure puts the
 *      old one back.
 *
 * A copy that can't replace itself (the mounted disk image, a translocated copy, a folder it
 * can't write) offers the download page instead. Signed builds never use this.
 */
import { execFile, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  accessSync,
  constants,
  createWriteStream,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { ManualUpdateReason } from '@strukt/shared';

/** The biggest ZIP Strukt downloads, whatever the feed says. Releases are well under it. */
export const MAX_UPDATE_BYTES = 1024 * 1024 * 1024;
const MAX_REDIRECTS = 5;

/** A failed step, with a plain line for Settings. */
export class UpdateCheckError extends Error {
  override name = 'UpdateCheckError';
}

/** Runs a program and resolves its stdout; rejects when it exits non-zero. */
export type Run = (file: string, args: string[]) => Promise<string>;

export const defaultRun: Run = (file, args) =>
  new Promise((resolve, reject) =>
    execFile(file, args, { maxBuffer: 16 << 20 }, (error, stdout, stderr) =>
      error ? reject(new Error(String(stderr || error.message).trim())) : resolve(stdout),
    ),
  );

/** `/X/Strukt.app/Contents/MacOS/Strukt` → `/X/Strukt.app`; null when it isn't in a bundle. */
export function bundleOf(execPath: string): string | null {
  const m = /^(.+\.app)\/Contents\/MacOS\/[^/]+$/.exec(execPath);
  return m ? m[1]! : null;
}

const canWrite = (dir: string): boolean => {
  try {
    accessSync(dir, constants.W_OK);
    return true;
  } catch {
    return false;
  }
};

/**
 * Why this copy can't replace itself, or null when it can. Checked before anything downloads:
 * a translocated copy (macOS runs it from a read-only path until it is moved), the mounted disk
 * image, or a folder (or bundle) it can't write.
 */
export function whyCantReplace(
  bundle: string | null,
  writable: (dir: string) => boolean = canWrite,
): ManualUpdateReason | null {
  if (!bundle) return 'read-only';
  if (bundle.includes('/AppTranslocation/')) return 'translocated';
  const parent = path.dirname(bundle);
  const ok = writable(parent) && writable(bundle) && writable(path.join(bundle, 'Contents'));
  if (ok) return null;
  return bundle.startsWith('/Volumes/') ? 'disk-image' : 'read-only';
}

export interface DownloadInput {
  url: string;
  /** The feed's origin: the ZIP and every redirect must stay on it. */
  origin: string;
  /** Where the ZIP goes; created new, never overwritten. */
  dest: string;
  sha256: string;
  /** The size the feed gave, when it gave one: the download must be exactly that. */
  size?: number;
  maxBytes?: number;
  fetch?: typeof fetch;
  signal?: AbortSignal;
}

const sameOrigin = (url: string, origin: string): boolean => {
  try {
    return new URL(url).origin === new URL(origin).origin;
  } catch {
    return false;
  }
};

/**
 * Downloads the update's ZIP and checks its SHA-256. Redirects are followed only on the feed's
 * origin, the size is capped, and a file that doesn't match is removed before this throws.
 */
export async function downloadUpdate(input: DownloadInput): Promise<void> {
  const doFetch = input.fetch ?? fetch;
  const cap = Math.min(input.size ?? Infinity, input.maxBytes ?? MAX_UPDATE_BYTES);
  let url = input.url;
  let res: Response | undefined;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    if (!sameOrigin(url, input.origin)) throw new UpdateCheckError('The download is not on the update site.');
    res = await doFetch(url, {
      redirect: 'manual',
      cache: 'no-store',
      signal: input.signal ?? AbortSignal.timeout(10 * 60_000),
    });
    if (res.status < 300 || res.status >= 400) break;
    const location = res.headers.get('location');
    void res.body?.cancel();
    if (!location) throw new UpdateCheckError('The download moved without saying where.');
    url = new URL(location, url).href;
    res = undefined;
  }
  if (!res) throw new UpdateCheckError('The download moved too many times.');
  if (res.status !== 200) {
    void res.body?.cancel();
    throw new UpdateCheckError(`The update site answered ${res.status}.`);
  }
  const length = Number(res.headers.get('content-length') ?? NaN);
  if (Number.isFinite(length) && length > cap) {
    void res.body?.cancel();
    throw new UpdateCheckError('The download is bigger than the update should be.');
  }
  if (!res.body) throw new UpdateCheckError('The download was empty.');

  const hash = createHash('sha256');
  const out = createWriteStream(input.dest, { flags: 'wx', mode: 0o600 });
  const closed = new Promise<void>((resolve, reject) => {
    out.on('close', resolve);
    out.on('error', reject);
  });
  let bytes = 0;
  try {
    const reader = res.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > cap) {
        void reader.cancel();
        throw new UpdateCheckError('The download is bigger than the update should be.');
      }
      hash.update(value);
      if (!out.write(value)) await new Promise((r) => out.once('drain', r));
    }
    out.end();
    await closed;
    if (input.size !== undefined && bytes !== input.size)
      throw new UpdateCheckError('The download is not the size the update site gave.');
    if (hash.digest('hex') !== input.sha256.toLowerCase())
      throw new UpdateCheckError("The download doesn't match its checksum.");
  } catch (error) {
    out.destroy();
    await closed.catch(() => undefined);
    rmSync(input.dest, { force: true });
    throw error;
  }
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const unescapeXml = (s: string) =>
  s.replace(
    /&(amp|lt|gt|quot|apos|#(\d+)|#x([0-9a-f]+));/gi,
    (_m, name: string, dec?: string, hex?: string) =>
      dec
        ? String.fromCodePoint(Number(dec))
        : hex
          ? String.fromCodePoint(parseInt(hex, 16))
          : ENTITIES[name]!,
  );

/**
 * The top-level string values of an XML property list (an app's Info.plist), so nested
 * dictionaries can't stand in for the app's own keys. A binary plist is refused.
 */
export function plistStrings(xml: string): Record<string, string> {
  if (xml.startsWith('bplist')) throw new UpdateCheckError("The new app's Info.plist can't be read.");
  const out: Record<string, string> = {};
  const tag = /<(\/?)(dict|array|key|string)(\s*\/)?>/g;
  let depth = 0;
  let key: string | null = null;
  for (let m = tag.exec(xml); m; m = tag.exec(xml)) {
    const [, close, name, selfClosing] = m as unknown as [string, string, string, string | undefined];
    if (name === 'dict' || name === 'array') {
      if (!selfClosing) depth += close ? -1 : 1;
      if (depth === 1 && !close) key = null;
      continue;
    }
    if (close || selfClosing) continue;
    const end = xml.indexOf(`</${name}>`, tag.lastIndex);
    if (end < 0) break;
    const text = unescapeXml(xml.slice(tag.lastIndex, end));
    tag.lastIndex = end + name.length + 3;
    if (depth !== 1) continue;
    if (name === 'key') key = text;
    else if (key !== null) {
      out[key] = text;
      key = null;
    }
  }
  return out;
}

/** The bundle id and version an app's Info.plist gives. */
export function bundleInfo(app: string): { id: string; version: string } {
  let xml: string;
  try {
    xml = readFileSync(path.join(app, 'Contents', 'Info.plist'), 'utf8');
  } catch {
    throw new UpdateCheckError('The new app has no Info.plist.');
  }
  const p = plistStrings(xml);
  return { id: p.CFBundleIdentifier ?? '', version: p.CFBundleShortVersionString ?? '' };
}

const inside = (root: string, target: string) => target === root || target.startsWith(`${root}${path.sep}`);

/**
 * Every symlink in the bundle stays inside it (frameworks link `Current` to `A`, and so on).
 * One with an absolute target, or one that leads out, fails the check.
 */
export function checkSymlinks(app: string): void {
  const root = path.resolve(app);
  const realRoot = realpathSync(root);
  const stack = [root];
  while (stack.length) {
    const dir = stack.pop()!;
    for (const name of readdirSync(dir)) {
      const file = path.join(dir, name);
      const st = lstatSync(file);
      if (st.isDirectory()) stack.push(file);
      else if (st.isSymbolicLink()) {
        const target = readlinkSync(file);
        const lexical = path.resolve(path.dirname(file), target);
        let real: string | null = null;
        try {
          real = realpathSync(file);
        } catch {
          // A dangling link: only its written target is checked.
        }
        if (path.isAbsolute(target) || !inside(root, lexical) || (real && !inside(realRoot, real)))
          throw new UpdateCheckError(
            `The new app has a link that points outside it (${path.relative(root, file)}).`,
          );
      }
    }
  }
}

export interface BundleExpectation {
  /** The running app's CFBundleIdentifier. */
  id: string;
  /** The version the feed offered. */
  version: string;
  /** The app's folder name, `Strukt.app`. */
  name: string;
}

/**
 * Checks the unzipped update in `dir` and returns its app: exactly one app of this name, this
 * app's bundle id, the offered version, a main binary, no link out of the bundle, and a valid
 * signature over all of it (unsigned builds are ad hoc signed).
 */
export async function checkBundle(dir: string, expect: BundleExpectation, run: Run): Promise<string> {
  const entries = readdirSync(dir).filter((n) => n !== '.DS_Store');
  if (entries.length !== 1 || entries[0] !== expect.name)
    throw new UpdateCheckError(`The download should hold only ${expect.name}.`);
  const app = path.join(dir, expect.name);
  const st = lstatSync(app);
  if (!st.isDirectory()) throw new UpdateCheckError(`${expect.name} in the download is not an app.`);
  const info = bundleInfo(app);
  if (info.id !== expect.id) throw new UpdateCheckError('The download is a different app.');
  if (info.version !== expect.version)
    throw new UpdateCheckError(
      `The download is version ${info.version || 'unknown'}, not ${expect.version}.`,
    );
  const binary = path.join(app, 'Contents', 'MacOS', path.basename(expect.name, '.app'));
  if (!existsSync(binary) || !lstatSync(binary).isFile())
    throw new UpdateCheckError('The new app has no program to run.');
  checkSymlinks(app);
  try {
    await run('/usr/bin/codesign', ['--verify', '--deep', '--strict', app]);
  } catch {
    throw new UpdateCheckError("The new app's signature is broken.");
  }
  return app;
}

/** The file operations the swap uses (a fake in tests makes one fail). */
export interface SwapFs {
  rename(from: string, to: string): void;
  remove(target: string): void;
  /** Copies a bundle when a rename can't cross volumes. */
  copy(from: string, to: string): void;
}

export const nodeSwapFs: SwapFs = {
  rename: renameSync,
  remove: (target) => rmSync(target, { recursive: true, force: true }),
  copy: (from, to) => {
    // ditto keeps the bundle's links, modes and signature as they are.
    const r = spawnSync('/usr/bin/ditto', [from, to], { encoding: 'utf8' });
    if (r.status !== 0) throw new Error(r.stderr || 'ditto failed');
  },
};

/** The names the swap uses next to the app, so a later launch can clean up after a crash. */
export const swapNames = (bundle: string, tag: string) => {
  const parent = path.dirname(bundle);
  const name = path.basename(bundle);
  return {
    incoming: path.join(parent, `.${name}.incoming-${tag}`),
    outgoing: path.join(parent, `.${name}.outgoing-${tag}`),
  };
};

/**
 * Replaces `bundle` with `staged`. The new app goes next to the old one first (a rename, or a
 * copy across volumes), then the old one is renamed away and the new one renamed in, each one
 * step. Any failure puts the old app back where it was and throws. The old app is removed last.
 * If that fails, a later launch removes it.
 */
export function swapBundle(bundle: string, staged: string, fs: SwapFs = nodeSwapFs, tag = `${process.pid}`) {
  const { incoming, outgoing } = swapNames(bundle, tag);
  fs.remove(incoming);
  fs.remove(outgoing);
  try {
    fs.rename(staged, incoming);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EXDEV') throw error;
    try {
      fs.copy(staged, incoming);
    } catch (copyError) {
      fs.remove(incoming);
      throw copyError;
    }
  }
  try {
    fs.rename(bundle, outgoing);
  } catch (error) {
    fs.remove(incoming);
    throw error;
  }
  try {
    fs.rename(incoming, bundle);
  } catch (error) {
    // Put the running version back before anything else.
    fs.rename(outgoing, bundle);
    fs.remove(incoming);
    throw error;
  }
  try {
    fs.remove(outgoing);
  } catch {
    // The next launch cleans it up (cleanLeftovers).
  }
}

/** Removes what an interrupted swap left next to the app. */
export function cleanLeftovers(bundle: string | null, fs: Pick<SwapFs, 'remove'> = nodeSwapFs): string[] {
  if (!bundle) return [];
  const parent = path.dirname(bundle);
  const prefix = `.${path.basename(bundle)}.`;
  let names: string[];
  try {
    names = readdirSync(parent);
  } catch {
    return [];
  }
  const left = names.filter((n) => n.startsWith(prefix) && /\.(incoming|outgoing)-\d+$/.test(n));
  for (const n of left)
    try {
      fs.remove(path.join(parent, n));
    } catch {
      // Left for the next launch.
    }
  return left;
}

/** An update ready to install. */
export interface OfferedUpdate {
  version: string;
  url: string;
  sha256: string;
  size?: number;
}

export interface SelfInstallerDeps {
  /** The running app's bundle (`/Applications/Strukt.app`), or null outside one. */
  bundle: string | null;
  /** The feed's origin: downloads stay on it. */
  origin: string;
  run?: Run;
  fetch?: typeof fetch;
  writable?: (dir: string) => boolean;
  /** Where the private temp folder goes (the user's temp folder). */
  tempRoot?: string;
  fs?: SwapFs;
}

/**
 * The unsigned build's installer: whether this copy can replace itself, getting a checked update
 * ready, and swapping it in.
 */
export function createSelfInstaller(deps: SelfInstallerDeps) {
  const run = deps.run ?? defaultRun;
  let staged: { app: string; temp: string; version: string } | null = null;
  const drop = () => {
    if (staged) rmSync(staged.temp, { recursive: true, force: true });
    staged = null;
  };

  return {
    blocked: (): ManualUpdateReason | null => whyCantReplace(deps.bundle, deps.writable),

    /** Downloads, unzips and checks `next`. Throws an UpdateCheckError with a plain line. */
    async prepare(next: OfferedUpdate): Promise<void> {
      if (!deps.bundle) throw new UpdateCheckError('Strukt is not running from an app.');
      if (staged?.version === next.version) return;
      drop();
      const running = bundleInfo(deps.bundle);
      // mkdtemp makes it readable by this user only.
      const temp = mkdtempSync(path.join(deps.tempRoot ?? tmpdir(), 'strukt-update-'));
      try {
        const zip = path.join(temp, 'update.zip');
        await downloadUpdate({
          url: next.url,
          origin: deps.origin,
          dest: zip,
          sha256: next.sha256,
          ...(next.size !== undefined ? { size: next.size } : {}),
          ...(deps.fetch ? { fetch: deps.fetch } : {}),
        });
        const out = path.join(temp, 'app');
        mkdirSync(out, { mode: 0o700 });
        try {
          await run('/usr/bin/ditto', ['-x', '-k', zip, out]);
        } catch {
          throw new UpdateCheckError("The download couldn't be unzipped.");
        }
        rmSync(zip, { force: true });
        const app = await checkBundle(
          out,
          { id: running.id, version: next.version, name: path.basename(deps.bundle) },
          run,
        );
        staged = { app, temp, version: next.version };
      } catch (error) {
        rmSync(temp, { recursive: true, force: true });
        throw error;
      }
    },

    /** The version that is ready, if any. */
    ready: (): string | null => staged?.version ?? null,

    /**
     * Swaps the checked update in. Clears the quarantine flag first, so macOS doesn't ask about
     * a build Strukt checked itself. Throws when the swap fails, and the running app is then back.
     */
    async install(): Promise<void> {
      if (!staged || !deps.bundle) throw new UpdateCheckError('No update is ready.');
      await run('/usr/bin/xattr', ['-d', '-r', 'com.apple.quarantine', staged.app]).catch(() => undefined);
      try {
        swapBundle(deps.bundle, staged.app, deps.fs);
      } finally {
        drop();
      }
    },

    dispose: drop,
  };
}
export type SelfInstaller = ReturnType<typeof createSelfInstaller>;
