import type { ForgeConfig } from '@electron-forge/shared-types';
import { VitePlugin } from '@electron-forge/plugin-vite';
import { FusesPlugin } from '@electron-forge/plugin-fuses';
import { AutoUnpackNativesPlugin } from '@electron-forge/plugin-auto-unpack-natives';
import { MakerZIP } from '@electron-forge/maker-zip';
import { MakerDMG } from '@electron-forge/maker-dmg';
import { FuseV1Options, FuseVersion } from '@electron/fuses';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { stageEditorServer } from './src/build/editorServer';
import { enginePlan, fetchNode, installEngineHelper, NODE_PIN } from './src/build/engineHelper';
import {
  signingPlan,
  skipWhenSigning,
  usesAppEntitlements,
  usesEngineEntitlements,
} from './src/build/signing';

// Signing and notarization turn on from the environment alone (D19.1, src/build/signing.ts):
// without APPLE_SIGNING_IDENTITY this is an unsigned test build, and updates stay off in it.
const signing = signingPlan();
// The engine helper (ADR 0024, src/build/engineHelper.ts): on unless STRUKT_ENGINE_HELPER=off.
// With it the engine and the strukt command never run as the app binary, so RunAsNode is off.
const engine = enginePlan();
const announced = new Set<string>();
const announce = () => {
  for (const note of [...signing.notes, ...engine.notes])
    if (!announced.has(note)) {
      announced.add(note);
      console.log(`[strukt] ${note}`);
    }
};
const APP_ENTITLEMENTS = path.resolve('build/entitlements.mac.plist');
const ENGINE_ENTITLEMENTS = path.resolve('build/entitlements.engine.plist');
// The editor server tarballs `pnpm install` fetches, and the folder that ships only the packaged
// arch's (src/build/editorServer.ts), so an Apple silicon Mac can build the Intel app too.
const EDITOR_SERVER = path.resolve('../../packages/editor/editor-server');
const EDITOR_SERVER_STAGED = path.resolve('dist/editor-server');
const appVersion = (JSON.parse(readFileSync('package.json', 'utf8')) as { version: string }).version;

const config: ForgeConfig = {
  packagerConfig: {
    name: 'Strukt',
    executableName: 'Strukt',
    appBundleId: 'dev.strukt.app',
    appCategoryType: 'public.app-category.developer-tools',
    icon: '../../packages/brand/app-icon',
    asar: true,
    // The engine helper's Node needs a newer macOS than Electron. The app asks for the same, so
    // an older Mac says so at once instead of the engine failing to start.
    // Today reads the calendars on this Mac (D36.14) only after you turn it on: these say why
    // when macOS asks.
    extendInfo: {
      ...(engine.helper ? { LSMinimumSystemVersion: NODE_PIN.minimumSystemVersion } : {}),
      NSCalendarsFullAccessUsageDescription:
        'Strukt reads your calendars to plan your day around meetings. It never changes them, and events stay on this Mac.',
      NSCalendarsUsageDescription:
        'Strukt reads your calendars to plan your day around meetings. It never changes them, and events stay on this Mac.',
    },
    // The editor frame (VS Code workbench page), served on strukt-editor:// by main.
    // The pinned editor server tarball for this build's arch (fetched by `pnpm install`, staged by
    // prePackage): a packaged app never downloads it.
    // The runtime (scripts/build-runtime.mjs): the bundled daemon, CLI and dashboard with their
    // packages, run by the app binary as Node, and the launcher ~/.local/bin/strukt links to.
    // The license and the third-party notices (`pnpm notices`), shown in the app's Resources.
    extraResource: [
      'assets',
      '../editor-frame/dist/editor-frame',
      'dist/editor-server',
      'dist/runtime',
      '../../LICENSE',
      '../../THIRD_PARTY_NOTICES.md',
    ],
    ...(signing.identity
      ? {
          osxSign: {
            identity: signing.identity,
            ...(signing.keychain ? { keychain: signing.keychain } : {}),
            // A failed signature fails the build instead of shipping an unsigned app as signed.
            continueOnError: false,
            ignore: (file: string) => skipWhenSigning(file),
            optionsForFile: (file: string) =>
              usesEngineEntitlements(file)
                ? { hardenedRuntime: true, entitlements: ENGINE_ENTITLEMENTS }
                : usesAppEntitlements(file)
                  ? { hardenedRuntime: true, entitlements: APP_ENTITLEMENTS }
                  : {},
          },
          ...(signing.notarize ? { osxNotarize: signing.notarize } : {}),
        }
      : {}),
  },
  hooks: {
    // The frame is a separate Vite build; make it current before starting or packaging.
    generateAssets: async (_config, _platform, arch) => {
      execFileSync('pnpm', ['--filter', '@strukt/editor-frame', 'build'], { stdio: 'inherit' });
      // Make sure the editor server tarball for this arch is there to ship (a no-op when it is).
      execFileSync(
        'node',
        ['../../packages/editor/scripts/fetch-reh.mjs', `--arch=${arch === 'universal' ? 'all' : arch}`],
        { stdio: 'inherit' },
      );
      mkdirSync(EDITOR_SERVER, { recursive: true });
    },
    // The engine helper goes into Contents/Frameworks before signing, so the signer and the ad hoc
    // signature below cover it like the app's own helpers. A failed download fails the build: an
    // app with RunAsNode off and no helper couldn't start its engine.
    packageAfterCopy: async (_config, buildPath, _electronVersion, platform, arch) => {
      if (!engine.helper || platform !== 'darwin') return;
      const node = await fetchNode({ arch, cacheDir: path.resolve('node_modules/.cache/strukt-engine') });
      const bundle = installEngineHelper({
        contents: path.resolve(buildPath, '../..'),
        node: node.binary,
        license: node.license,
        version: appVersion,
      });
      console.log(`[strukt] engine helper: ${bundle} (Node ${NODE_PIN.version}, ${arch})`);
    },
    // The daemon, CLI and dashboard a packaged app runs outside its window (`pnpm dev` runs the
    // sources instead, so only packaging builds them). The runtime records whether this build
    // is signed: the app turns updates on only then.
    prePackage: async (_config, platform, arch) => {
      announce();
      // A packaged app never downloads the editor server, so packaging fails without its
      // tarball (verified). The e2e build (STRUKT_E2E=1) is a test build and may go without.
      if (platform === 'darwin' && process.env.STRUKT_E2E !== '1')
        execFileSync(
          'node',
          [
            '../../packages/editor/scripts/fetch-reh.mjs',
            `--arch=${arch === 'universal' ? 'all' : arch}`,
            '--require',
          ],
          { stdio: 'inherit' },
        );
      const staged = stageEditorServer({ from: EDITOR_SERVER, to: EDITOR_SERVER_STAGED, arch });
      console.log(`[strukt] editor server for ${arch}: ${staged.join(', ') || 'none'}`);
      // The runtime ships the prebuilds, platform packages and native addon for this arch.
      execFileSync('node', ['scripts/build-runtime.mjs'], {
        stdio: 'inherit',
        env: { ...process.env, STRUKT_SIGNED: signing.identity ? '1' : '0', STRUKT_TARGET_ARCH: arch },
      });
    },
    // An unsigned build still needs one signature that covers the whole app. Packaging changes the
    // Info.plist and resources after Electron's own ad-hoc signature, which macOS then reports as
    // "damaged" on a downloaded copy, with no Open Anyway. Signing it ad hoc here, last, makes it a
    // plain unsigned app that Privacy & Security lets you open.
    postPackage: async (_config, { platform, outputPaths }) => {
      if (platform !== 'darwin' || signing.identity) return;
      for (const out of outputPaths) {
        const app = path.join(out, 'Strukt.app');
        execFileSync('codesign', ['--force', '--deep', '--sign', '-', app], { stdio: 'inherit' });
        execFileSync('codesign', ['--verify', '--deep', '--strict', app], { stdio: 'inherit' });
        console.log(`[strukt] signed ad hoc: ${app}`);
      }
    },
    postMake: async (_config, results) => {
      announce();
      return results;
    },
  },
  // ZIP is what updates install from (Squirrel.Mac); the DMG is what people download.
  makers: [new MakerZIP({}, ['darwin']), new MakerDMG({ format: 'ULFO' }, ['darwin'])],
  plugins: [
    new AutoUnpackNativesPlugin({}),
    new VitePlugin({
      build: [
        { entry: 'src/main.ts', config: 'vite.main.config.ts', target: 'main' },
        { entry: 'src/preload.ts', config: 'vite.preload.config.ts', target: 'preload' },
      ],
      renderer: [{ name: 'main_window', config: 'vite.renderer.config.ts' }],
    }),
    // Secure defaults baked into the binary. RunAsNode is off when the engine helper ships (ADR
    // 0024). Only a build without it still runs the engine with ELECTRON_RUN_AS_NODE.
    new FusesPlugin({
      version: FuseVersion.V1,
      [FuseV1Options.RunAsNode]: !engine.helper,
      [FuseV1Options.EnableCookieEncryption]: true,
      [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
      // Playwright attaches through Node's inspect flags, so only the e2e build (STRUKT_E2E=1) allows them.
      [FuseV1Options.EnableNodeCliInspectArguments]: process.env.STRUKT_E2E === '1',
      [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: true,
      [FuseV1Options.OnlyLoadAppFromAsar]: true,
    }),
  ],
};

export default config;
