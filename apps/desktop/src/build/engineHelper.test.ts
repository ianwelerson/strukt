import * as shared from '@strukt/shared';
import { execFileSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  ENGINE_HELPER_BUNDLE_ID,
  ENGINE_HELPER_NAME,
  engineInfoPlist,
  enginePlan,
  fetchNode,
  installEngineHelper,
  NODE_PIN,
  sha256,
} from './engineHelper';
import { ENGINE_HELPER_EXECUTABLE, launcherScript } from './launcher';
import { usesAppEntitlements, usesEngineEntitlements } from './signing';

const dirs: string[] = [];
const temp = (prefix: string) => {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
};
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

/** A Node binary at `to`: a hard link of this Node (fast), or a copy. */
const nodeAt = (to: string) => {
  mkdirSync(path.dirname(to), { recursive: true });
  try {
    linkSync(process.execPath, to);
  } catch {
    copyFileSync(process.execPath, to);
  }
};

describe('the engine helper plan', () => {
  it('ships the helper by default and builds without it when asked', () => {
    expect(enginePlan({})).toMatchObject({ helper: true });
    expect(enginePlan({}).notes.join('\n')).toMatch(/RunAsNode fuse is off/);
    for (const off of ['off', '0', 'false', ' OFF '])
      expect(enginePlan({ STRUKT_ENGINE_HELPER: off })).toMatchObject({ helper: false });
    expect(enginePlan({ STRUKT_ENGINE_HELPER: 'off' }).notes.join('\n')).toMatch(/fuse stays on/);
  });

  it('uses the same names as the app and the engine do', () => {
    expect(ENGINE_HELPER_NAME).toBe(shared.ENGINE_HELPER_NAME);
    expect(ENGINE_HELPER_BUNDLE_ID).toBe(shared.ENGINE_HELPER_BUNDLE_ID);
    expect(path.join('/A.app/Contents', ENGINE_HELPER_EXECUTABLE)).toBe(
      shared.engineHelperBinary('/A.app/Contents'),
    );
  });

  it('pins a Node build with a checksum for both Mac architectures', () => {
    for (const arch of ['arm64', 'x64']) {
      const build = NODE_PIN.builds[arch]!;
      expect(build.url).toMatch(
        new RegExp(
          `^https://nodejs\\.org/dist/v${NODE_PIN.version}/node-v${NODE_PIN.version}-darwin-${arch}\\.tar\\.xz$`,
        ),
      );
      expect(build.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(build.member).toBe(`node-v${NODE_PIN.version}-darwin-${arch}/bin/node`);
    }
  });
});

describe('the helper bundle', () => {
  it.skipIf(process.platform !== 'darwin')('writes a valid Info.plist that keeps it out of the Dock', () => {
    const file = path.join(temp('strukt-plist-'), 'Info.plist');
    writeFileSync(file, engineInfoPlist('1.2.3'));
    execFileSync('plutil', ['-lint', file]);
    const read = (key: string) =>
      execFileSync('plutil', ['-extract', key, 'raw', file], { encoding: 'utf8' }).trim();
    expect(read('CFBundleExecutable')).toBe('Strukt Engine');
    expect(read('CFBundleIdentifier')).toBe('dev.strukt.app.engine');
    expect(read('CFBundleShortVersionString')).toBe('1.2.3');
    expect(read('LSMinimumSystemVersion')).toBe(NODE_PIN.minimumSystemVersion);
    expect(read('LSUIElement')).toBe('true');
    expect(read('LSBackgroundOnly')).toBe('true');
  });

  it('installs into Contents/Frameworks with the Node binary and its license', () => {
    const contents = path.join(temp('strukt-install-'), 'Strukt.app', 'Contents');
    const node = path.join(temp('strukt-node-'), 'node');
    writeFileSync(node, '#!/bin/sh\necho node\n');
    const license = path.join(path.dirname(node), 'LICENSE');
    writeFileSync(license, 'Node.js is licensed for use as follows:\n');
    const bundle = installEngineHelper({ contents, node, license, version: '1.0.0' });
    expect(bundle).toBe(path.join(contents, 'Frameworks', 'Strukt Engine.app'));
    const binary = shared.engineHelperBinary(contents);
    expect(readFileSync(binary, 'utf8')).toContain('echo node');
    expect(statSync(binary).mode & 0o111).toBeTruthy();
    expect(readFileSync(path.join(bundle, 'Contents', 'Info.plist'), 'utf8')).toContain(
      'dev.strukt.app.engine',
    );
    expect(readFileSync(path.join(bundle, 'Contents', 'Resources', 'LICENSE.node.txt'), 'utf8')).toMatch(
      /Node\.js/,
    );
    // Installing again replaces it.
    installEngineHelper({ contents, node, version: '1.0.1' });
    expect(existsSync(path.join(bundle, 'Contents', 'Resources', 'LICENSE.node.txt'))).toBe(false);
  });

  it('signs the helper and its binary with the engine’s entitlements, not the app’s', () => {
    const app = '/out/Strukt-darwin-arm64/Strukt.app';
    const helper = `${app}/Contents/Frameworks/Strukt Engine.app`;
    expect(usesEngineEntitlements(helper)).toBe(true);
    expect(usesEngineEntitlements(`${helper}/Contents/MacOS/Strukt Engine`)).toBe(true);
    expect(usesAppEntitlements(helper)).toBe(false);
    expect(usesAppEntitlements(`${helper}/Contents/MacOS/Strukt Engine`)).toBe(false);
    expect(usesEngineEntitlements(app)).toBe(false);
    expect(usesEngineEntitlements(`${app}/Contents/MacOS/Strukt`)).toBe(false);
    expect(usesEngineEntitlements(`${app}/Contents/Frameworks/Strukt Helper.app`)).toBe(false);
  });
});

describe('fetching the pinned Node', () => {
  async function tarball(version: string, arch: string) {
    const dir = temp('strukt-tar-');
    const top = `node-v${version}-darwin-${arch}`;
    mkdirSync(path.join(dir, top, 'bin'), { recursive: true });
    writeFileSync(path.join(dir, top, 'bin', 'node'), '#!/bin/sh\necho fake node\n');
    writeFileSync(path.join(dir, top, 'LICENSE'), 'Node.js license\n');
    writeFileSync(path.join(dir, top, 'README.md'), 'not extracted\n');
    const file = path.join(dir, `${top}.tar.xz`);
    execFileSync('tar', ['-cJf', file, '-C', dir, top]);
    return { file, sha: await sha256(file), member: `${top}/bin/node` };
  }

  it('downloads once, checks the checksum and extracts only the binary and the license', async () => {
    const t = await tarball('9.9.9', 'arm64');
    const pin = {
      ...NODE_PIN,
      version: '9.9.9',
      builds: { arm64: { url: 'https://example.invalid/n.tar.xz', sha256: t.sha, member: t.member } },
    };
    let downloads = 0;
    const fakeFetch = (async () => {
      downloads++;
      return new Response(readFileSync(t.file));
    }) as unknown as typeof fetch;
    const cacheDir = temp('strukt-cache-');
    const got = await fetchNode({ arch: 'arm64', cacheDir, pin, fetch: fakeFetch });
    expect(readFileSync(got.binary, 'utf8')).toContain('fake node');
    expect(readFileSync(got.license, 'utf8')).toContain('Node.js license');
    expect(existsSync(path.join(path.dirname(got.binary), 'README.md'))).toBe(false);
    await fetchNode({ arch: 'arm64', cacheDir, pin, fetch: fakeFetch });
    expect(downloads).toBe(1);
  });

  it('refuses a download that does not match its checksum', async () => {
    const t = await tarball('9.9.8', 'x64');
    const pin = {
      ...NODE_PIN,
      version: '9.9.8',
      builds: { x64: { url: 'https://example.invalid/n.tar.xz', sha256: '0'.repeat(64), member: t.member } },
    };
    const fakeFetch = (async () => new Response(readFileSync(t.file))) as unknown as typeof fetch;
    const cacheDir = temp('strukt-cache-');
    await expect(fetchNode({ arch: 'x64', cacheDir, pin, fetch: fakeFetch })).rejects.toThrow(
      /doesn't match its checksum/,
    );
    await expect(fetchNode({ arch: 'riscv', cacheDir, pin, fetch: fakeFetch })).rejects.toThrow(
      /No pinned Node build/,
    );
  });
});

describe('the strukt launcher', () => {
  /** A packaged app's layout with the launcher, and a CLI entry that reports how it ran. */
  function fakeApp() {
    const contents = path.join(temp('strukt-launch-'), 'Strukt.app', 'Contents');
    const runtime = path.join(contents, 'Resources', 'runtime');
    mkdirSync(path.join(runtime, 'bin'), { recursive: true });
    mkdirSync(path.join(runtime, 'dist'), { recursive: true });
    writeFileSync(path.join(runtime, 'bin', 'strukt'), launcherScript(), { mode: 0o755 });
    writeFileSync(
      path.join(runtime, 'dist', 'cli.mjs'),
      `console.log(JSON.stringify({ execPath: process.execPath, args: process.argv.slice(2), runAsNode: process.env.ELECTRON_RUN_AS_NODE ?? null, nodeOptions: process.env.NODE_OPTIONS ?? null, daemon: process.env.STRUKT_DAEMON_ENTRY }));\n`,
    );
    // Linked from elsewhere, as ~/.local/bin/strukt is.
    const link = path.join(temp('strukt-bin-'), 'strukt');
    symlinkSync(path.join(runtime, 'bin', 'strukt'), link);
    return { contents, runtime, link };
  }
  const run = (link: string, env: NodeJS.ProcessEnv = {}) =>
    JSON.parse(
      execFileSync(link, ['status', '--json'], { encoding: 'utf8', env: { PATH: process.env.PATH, ...env } }),
    ) as {
      execPath: string;
      args: string[];
      runAsNode: string | null;
      nodeOptions: string | null;
      daemon: string;
    };

  it('runs the CLI with the engine helper, never the app binary, and keeps NODE_OPTIONS out', () => {
    const { contents, runtime, link } = fakeApp();
    const helper = shared.engineHelperBinary(contents);
    nodeAt(helper);
    const out = run(link, { NODE_OPTIONS: '--max-old-space-size=64', ELECTRON_RUN_AS_NODE: '1' });
    expect(realish(out.execPath)).toBe(realish(helper));
    expect(shared.isEngineHelper(out.execPath)).toBe(true);
    expect(out).toMatchObject({ args: ['status', '--json'], runAsNode: null, nodeOptions: null });
    expect(realish(out.daemon)).toBe(realish(path.join(runtime, 'dist', 'daemon.mjs')));
  });

  it('runs it with the app binary as Node in a build without the helper', () => {
    const { contents, link } = fakeApp();
    // Node stands in for the app binary; it ignores ELECTRON_RUN_AS_NODE, so it shows as set.
    nodeAt(path.join(contents, 'MacOS', 'Strukt'));
    const out = run(link);
    expect(realish(out.execPath)).toBe(realish(path.join(contents, 'MacOS', 'Strukt')));
    expect(out.runAsNode).toBe('1');
  });
});

/** /var and /private/var are the same folder on macOS. */
const realish = (p: string) => p.replace(/^\/private\//, '/');
