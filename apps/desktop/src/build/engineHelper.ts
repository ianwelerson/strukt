/**
 * The engine helper for packaged builds (ADR 0024). A packaged app runs its engine (daemon), the
 * `strukt` command and the terminal dashboard with this helper instead of its own binary in Node
 * mode, so the app ships with Electron's RunAsNode fuse off: no other program can start
 * Strukt.app as a script runner and borrow its identity and privacy grants.
 *
 * The helper is the official Node.js runtime, pinned by version and checksum, in its own bundle
 * inside the app (`Contents/Frameworks/Strukt Engine.app`), with its own name and bundle id. It is
 * on by default; `STRUKT_ENGINE_HELPER=off` builds without it (offline builds), and then the fuse
 * stays on and the engine runs as the app binary, as before.
 *
 * Signing uses the same environment as the app's (src/build/signing.ts): with an identity, the
 * helper is signed with the hardened runtime and its own entitlements, then notarized with the app.
 *
 * This module only reads the environment and files and writes the bundle; the Forge config calls it.
 */
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  createReadStream,
  existsSync,
  mkdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';

// The same names as @strukt/shared's engineHelper.ts (a test keeps them equal). The Forge config
// loads this file on its own, so it imports nothing from the workspace.
export const ENGINE_HELPER_NAME = 'Strukt Engine';
export const ENGINE_HELPER_BUNDLE_ID = 'dev.strukt.app.engine';
const engineHelperBundle = (contents: string) =>
  path.join(contents, 'Frameworks', `${ENGINE_HELPER_NAME}.app`);

type Env = Readonly<Record<string, string | undefined>>;

export interface NodeBuild {
  url: string;
  sha256: string;
  /** The binary inside the tarball. */
  member: string;
}

/**
 * The Node.js runtime the helper is. Checked against nodejs.org's SHASUMS256.txt when pinned.
 * Native code in the runtime is Node-API only, so it loads here as it does in Electron.
 */
export const NODE_PIN = {
  version: '26.13.0',
  /** The oldest macOS this Node build runs on (its LC_BUILD_VERSION minos). */
  minimumSystemVersion: '13.5',
  builds: {
    arm64: {
      url: 'https://nodejs.org/dist/v26.13.0/node-v26.13.0-darwin-arm64.tar.xz',
      sha256: '6f5b3187d9df9fc007e881167905bc7d69ad26450ddc377c83d63256a2495b6e',
      member: 'node-v26.13.0-darwin-arm64/bin/node',
    },
    x64: {
      url: 'https://nodejs.org/dist/v26.13.0/node-v26.13.0-darwin-x64.tar.xz',
      sha256: '8bd636bc981a92e1ab930c02340eece2076eb1aaf94d14e421cdeeddc1292298',
      member: 'node-v26.13.0-darwin-x64/bin/node',
    },
  } as Record<string, NodeBuild>,
};

export interface EnginePlan {
  /** Ship the helper and turn RunAsNode off. */
  helper: boolean;
  notes: string[];
}

/** Reads what to do from the environment. Never throws. */
export function enginePlan(env: Env = process.env): EnginePlan {
  const value = env.STRUKT_ENGINE_HELPER?.trim().toLowerCase();
  if (value === 'off' || value === '0' || value === 'false')
    return {
      helper: false,
      notes: [
        'Engine: the app binary runs the engine as Node (STRUKT_ENGINE_HELPER=off), so the RunAsNode fuse stays on.',
      ],
    };
  return {
    helper: true,
    notes: [
      `Engine: its own helper (${ENGINE_HELPER_NAME}.app, Node ${NODE_PIN.version}) runs the engine and the strukt command, so the RunAsNode fuse is off.`,
    ],
  };
}

const xml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** The helper bundle's Info.plist. It never shows in the Dock or the app switcher. */
export function engineInfoPlist(
  version: string,
  minimumSystemVersion = NODE_PIN.minimumSystemVersion,
): string {
  const entries: [string, string | boolean][] = [
    ['CFBundleDevelopmentRegion', 'en'],
    ['CFBundleDisplayName', ENGINE_HELPER_NAME],
    ['CFBundleExecutable', ENGINE_HELPER_NAME],
    ['CFBundleIdentifier', ENGINE_HELPER_BUNDLE_ID],
    ['CFBundleInfoDictionaryVersion', '6.0'],
    ['CFBundleName', ENGINE_HELPER_NAME],
    ['CFBundlePackageType', 'APPL'],
    ['CFBundleShortVersionString', version],
    ['CFBundleVersion', version],
    ['LSBackgroundOnly', true],
    ['LSMinimumSystemVersion', minimumSystemVersion],
    ['LSUIElement', true],
  ];
  const body = entries
    .map(
      ([k, v]) =>
        `  <key>${xml(k)}</key>\n  ${typeof v === 'boolean' ? (v ? '<true/>' : '<false/>') : `<string>${xml(v)}</string>`}`,
    )
    .join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
${body}
</dict>
</plist>
`;
}

export async function sha256(file: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer);
  return hash.digest('hex');
}

export interface FetchNodeOptions {
  arch: string;
  /** Where downloads and the extracted binary are kept between builds. */
  cacheDir: string;
  pin?: typeof NODE_PIN;
  fetch?: typeof globalThis.fetch;
}

export interface FetchedNode {
  binary: string;
  /** Node's license, from the same tarball. */
  license: string;
}

/**
 * The pinned Node binary for `arch`: downloaded once into the cache, checked against its
 * checksum, then extracted. A download that doesn't match is removed and the build fails.
 */
export async function fetchNode(options: FetchNodeOptions): Promise<FetchedNode> {
  const pin = options.pin ?? NODE_PIN;
  const build = pin.builds[options.arch];
  if (!build) throw new Error(`No pinned Node build for ${options.arch}.`);
  const dir = path.join(options.cacheDir, `node-${pin.version}-${options.arch}`);
  const tarball = path.join(dir, build.url.split('/').pop()!);
  const binary = path.join(dir, 'node');
  const license = path.join(dir, 'LICENSE');
  const licenseMember = path.posix.join(path.posix.dirname(path.posix.dirname(build.member)), 'LICENSE');
  const stamp = path.join(dir, 'node.sha256');
  mkdirSync(dir, { recursive: true });
  if (!existsSync(tarball) || (await sha256(tarball)) !== build.sha256) {
    const partial = `${tarball}.partial`;
    const response = await (options.fetch ?? fetch)(build.url, { redirect: 'follow' });
    if (!response.ok) throw new Error(`Couldn't download Node ${pin.version} (HTTP ${response.status}).`);
    writeFileSync(partial, Buffer.from(await response.arrayBuffer()));
    if ((await sha256(partial)) !== build.sha256) {
      rmSync(partial, { force: true });
      throw new Error(`The Node ${pin.version} download for ${options.arch} doesn't match its checksum.`);
    }
    renameSync(partial, tarball);
    rmSync(binary, { force: true });
  }
  if (!existsSync(binary) || !existsSync(license) || !existsSync(stamp)) {
    const out = path.join(dir, 'extract');
    rmSync(out, { recursive: true, force: true });
    mkdirSync(out, { recursive: true });
    // Only these members, by their exact names: nothing else in the tarball is written anywhere.
    execFileSync('tar', ['-xf', tarball, '-C', out, build.member, licenseMember], { stdio: 'ignore' });
    renameSync(path.join(out, build.member), binary);
    renameSync(path.join(out, licenseMember), license);
    rmSync(out, { recursive: true, force: true });
    chmodSync(binary, 0o755);
    writeFileSync(stamp, `${build.sha256}\n`);
  }
  return { binary, license };
}

export interface InstallOptions {
  /** The app bundle's `Contents` folder. */
  contents: string;
  /** The Node binary to ship as the helper. */
  node: string;
  /** The app's version, for the helper's Info.plist. */
  version: string;
  /** Node's license file, kept in the helper's Resources. */
  license?: string;
  minimumSystemVersion?: string;
}

/**
 * Writes `Contents/Frameworks/Strukt Engine.app` into a packaged app: the Info.plist, the Node
 * binary as `Contents/MacOS/Strukt Engine` and Node's license. Returns the bundle's path.
 */
export function installEngineHelper(options: InstallOptions): string {
  const bundle = engineHelperBundle(options.contents);
  rmSync(bundle, { recursive: true, force: true });
  const macos = path.join(bundle, 'Contents', 'MacOS');
  const resources = path.join(bundle, 'Contents', 'Resources');
  mkdirSync(macos, { recursive: true });
  mkdirSync(resources, { recursive: true });
  writeFileSync(
    path.join(bundle, 'Contents', 'Info.plist'),
    engineInfoPlist(options.version, options.minimumSystemVersion),
  );
  writeFileSync(path.join(bundle, 'Contents', 'PkgInfo'), 'APPL????');
  const binary = path.join(macos, ENGINE_HELPER_NAME);
  copyFileSync(options.node, binary);
  chmodSync(binary, 0o755);
  if (options.license) copyFileSync(options.license, path.join(resources, 'LICENSE.node.txt'));
  return bundle;
}
