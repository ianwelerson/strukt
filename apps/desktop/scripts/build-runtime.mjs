// Builds what the packaged app runs outside its window: the daemon, the `strukt` command and the
// terminal dashboard, run by the engine helper (Contents/Frameworks/Strukt Engine.app, ADR 0024;
// the Forge config adds it), or by Electron's own Node (ELECTRON_RUN_AS_NODE) in a build without
// it. Forge ships the result as Contents/Resources/runtime:
//
//   runtime/package.json            the version and build (commit) the daemon and CLI report, and
//                                   whether this build is signed and where it updates from (D19)
//   runtime/dist/{daemon,cli,tui,mcp-shim}.mjs  Strukt's own code, bundled (workspace packages inlined)
//   runtime/node_modules/           the third-party packages the bundles import, copied as is
//   runtime/migrations/             the database migrations (`../migrations` from dist)
//   runtime/build/Release/…node     the native addon (`../build/Release` from dist)
//   runtime/bin/strukt              the launcher ~/.local/bin/strukt links to
//
// Native code is Node-API only (better-sqlite3's prebuilds, our addon), so one build loads in
// Node and in Electron; nothing is rebuilt. Prebuilds for other systems are left out: they would
// only add size, and signing (D19.1) wants nothing in the bundle it can't sign.
//
// One build per Mac type: STRUKT_TARGET_ARCH (arm64 or x64, set by the Forge config from the
// arch it packages; default this Mac's) picks the prebuilds and platform packages that ship, and
// the native addon must be built for it. So an Apple silicon Mac can build the Intel app too.
//
// Environment: STRUKT_BUILD_ID (the commit; defaults to the repo's HEAD), STRUKT_SIGNED=1 (set
// by the Forge config when it signs), STRUKT_UPDATE_URL (where the update feeds live; default
// https://downloads.strukt.app, `none` for a build without updates), STRUKT_UPDATE_TEST_URL (a
// local feed at http://127.0.0.1:<port>, for testing updates of unsigned builds only).
import { build } from 'vite';
import { execFileSync } from 'node:child_process';
import { builtinModules } from 'node:module';
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launcherScript } from '../src/build/launcher.ts';

const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repo = path.resolve(desktop, '../..');
const out = path.join(desktop, 'dist/runtime');

const ENTRIES = {
  daemon: { file: path.join(repo, 'apps/daemon/src/main.ts'), run: false },
  cli: { file: path.join(repo, 'apps/cli/src/main.ts'), run: true },
  tui: { file: path.join(repo, 'apps/tui/src/main.tsx'), run: true },
  // The stdio shim other agents start to reach Strukt's tools (D23.3). The engine finds it beside
  // its own bundle; it runs when it loads.
  'mcp-shim': { file: path.join(repo, 'packages/providers/src/host-endpoint/shim.ts'), run: false },
};
const TARGET_ARCH = process.env.STRUKT_TARGET_ARCH?.trim() || process.arch;
if (TARGET_ARCH !== 'arm64' && TARGET_ARCH !== 'x64')
  throw new Error(`STRUKT_TARGET_ARCH is arm64 or x64, not ${TARGET_ARCH}.`);
const BUILTINS = new Set([...builtinModules, ...builtinModules.map((m) => `node:${m}`)]);

/** A bare import of a third-party package: shipped in node_modules, not bundled. */
const isThirdParty = (id) =>
  !id.startsWith('.') &&
  !path.isAbsolute(id) &&
  !id.startsWith('\0') &&
  !id.startsWith('virtual:') &&
  !id.startsWith('@strukt/') &&
  !BUILTINS.has(id);
const packageName = (id) =>
  id
    .split('/')
    .slice(0, id.startsWith('@') ? 2 : 1)
    .join('/');

/** Where each external was imported from, so it resolves from the package that asked for it. */
const importers = new Map();
// Loaded with createRequire at run time, so the bundler doesn't see them.
const RUNTIME_REQUIRES = {
  'tree-sitter-bash': 'packages/policy',
  gifenc: 'packages/verify',
  'playwright-core': 'packages/verify',
  // A space's terminals (ADR 0064): Node-API prebuilds and the spawn-helper they start shells with.
  'node-pty': 'apps/daemon',
};

async function bundle() {
  const result = await build({
    configFile: false,
    root: repo,
    logLevel: 'warn',
    // The tui's JSX uses the automatic runtime.
    oxc: { jsx: { runtime: 'automatic' } },
    plugins: [
      {
        name: 'strukt-runtime-entries',
        resolveId(id) {
          return id.startsWith('virtual:entry/') ? `\0${id}` : null;
        },
        load(id) {
          if (!id.startsWith('\0virtual:entry/')) return null;
          const entry = ENTRIES[id.slice('\0virtual:entry/'.length)];
          // The CLI and the dashboard export main(); the daemon runs when it loads.
          return entry.run
            ? `import { main } from ${JSON.stringify(entry.file)};\nprocess.exitCode = await main(process.argv.slice(2));\n`
            : `import ${JSON.stringify(entry.file)};\n`;
        },
      },
      {
        name: 'strukt-runtime-externals',
        enforce: 'pre',
        resolveId(id, importer) {
          if (!isThirdParty(id)) return null;
          const name = packageName(id);
          if (importer && !importers.has(name)) importers.set(name, path.dirname(importer));
          return { id, external: true };
        },
      },
    ],
    build: {
      ssr: true,
      target: 'node24',
      outDir: path.join(out, 'dist'),
      emptyOutDir: true,
      minify: false,
      sourcemap: false,
      reportCompressedSize: false,
      rollupOptions: {
        input: Object.fromEntries(Object.keys(ENTRIES).map((k) => [k, `virtual:entry/${k}`])),
        output: { format: 'es', entryFileNames: '[name].mjs', chunkFileNames: '[name]-[hash].mjs' },
      },
    },
    ssr: { noExternal: true, target: 'node' },
  });
  return result;
}

/**
 * A platform package for another Mac type (`@anthropic-ai/claude-agent-sdk-darwin-arm64` in an
 * Intel build). An Apple silicon Mac installs both (pnpm-workspace.yaml), and only one ships.
 */
const otherMacPackage = (name, arch = TARGET_ARCH) => {
  const m = /[-/]darwin-(arm64|x64)$/.exec(name);
  return m !== null && m[1] !== arch;
};

/** Copies a package and, recursively, every dependency it has installed, into node_modules. */
function copyPackages() {
  const modules = path.join(out, 'node_modules');
  /** name → the real folder already copied for it */
  const copied = new Map();
  for (const [name, from] of Object.entries(RUNTIME_REQUIRES))
    if (!importers.has(name)) importers.set(name, path.join(repo, from));
  const queue = [...importers].map(([name, from]) => ({ name, from, into: modules }));
  while (queue.length) {
    const { name, from, into } = queue.shift();
    if (otherMacPackage(name)) continue;
    const dir = findPackageDir(name, from);
    if (!dir) {
      // Optional dependencies for other platforms aren't installed; that's fine.
      continue;
    }
    const top = copied.get(name);
    if (top === dir) continue;
    // A second version of a name nests under the package that needs it.
    const target = top === undefined ? path.join(modules, name) : path.join(into, name);
    if (top === undefined) copied.set(name, dir);
    else if (existsSync(target)) continue;
    cpSync(dir, target, {
      recursive: true,
      dereference: true,
      filter: (src) => !src.slice(dir.length).split(path.sep).includes('node_modules'),
    });
    const pkg = JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8'));
    for (const dep of Object.keys({ ...pkg.dependencies, ...pkg.optionalDependencies }))
      queue.push({ name: dep, from: dir, into: path.join(target, 'node_modules') });
  }
  return copied;
}

/** Node's lookup: the nearest node_modules/<name> above `from` (pnpm puts a package's deps next to it). */
function findPackageDir(name, from) {
  let dir = from;
  while (dir !== path.dirname(dir)) {
    const candidate = path.join(dir, 'node_modules', name, 'package.json');
    if (existsSync(candidate)) return path.dirname(realpathSync(candidate));
    dir = path.dirname(dir);
  }
  return null;
}

/**
 * Removes prebuilt native code for other systems from every `prebuilds` folder (`linux-x64`,
 * `win32-arm64.node`, …), keeping the target Mac's (`darwin-arm64`) and universal macOS builds.
 */
function pruneOtherPlatforms(root, arch = TARGET_ARCH) {
  let removed = 0;
  const keep = (name) => {
    const base = name.replace(/\.node$/, '');
    return base === `darwin-${arch}` || /^darwin-(x64\+arm64|arm64\+x64|universal)$/.test(base);
  };
  const visit = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const full = path.join(dir, entry.name);
      if (entry.name !== 'prebuilds') {
        visit(full);
        continue;
      }
      for (const target of readdirSync(full)) {
        if (keep(target)) continue;
        rmSync(path.join(full, target), { recursive: true, force: true });
        removed++;
      }
    }
  };
  visit(root);
  return removed;
}

/** The commit this build is made from: STRUKT_BUILD_ID, else the repo's HEAD, else none (`dev`). */
function buildId() {
  const given = process.env.STRUKT_BUILD_ID?.trim().toLowerCase();
  if (given && /^[0-9a-f]{7,40}$/.test(given)) return given.slice(0, 12);
  try {
    return execFileSync('git', ['rev-parse', '--short=12', 'HEAD'], { cwd: repo, encoding: 'utf8' }).trim();
  } catch {
    return 'dev';
  }
}

rmSync(out, { recursive: true, force: true });
await bundle();
const copied = copyPackages();
const pruned = pruneOtherPlatforms(path.join(out, 'node_modules'));
const desktopPkg = JSON.parse(readFileSync(path.join(desktop, 'package.json'), 'utf8'));
const signed = process.env.STRUKT_SIGNED === '1';
// A test build that updates from a local feed (ADR 0025): STRUKT_UPDATE_TEST_URL is
// http://127.0.0.1:<port>, for unsigned builds only. The release checks refuse such a build.
const testUrl = (process.env.STRUKT_UPDATE_TEST_URL ?? '').trim();
if (testUrl && (signed || !/^http:\/\/127\.0\.0\.1:\d+$/.test(testUrl)))
  throw new Error('STRUKT_UPDATE_TEST_URL is http://127.0.0.1:<port>, in an unsigned build only.');
const updateUrl = testUrl || (process.env.STRUKT_UPDATE_URL ?? '').trim() || 'https://downloads.strukt.app';
const runtimePkg = {
  name: 'strukt-runtime',
  private: true,
  version: desktopPkg.version,
  type: 'module',
  build: buildId(),
  // Read by the app's main process: Squirrel.Mac updates a signed build, an unsigned one updates
  // itself (D19.2, ADR 0025). Either needs a feed.
  strukt: {
    signed,
    updateUrl: testUrl || /^https:\/\/[a-z0-9.-]+(:\d+)?$/i.test(updateUrl) ? updateUrl : null,
    ...(testUrl ? { testFeed: true } : {}),
  },
};
writeFileSync(path.join(out, 'package.json'), `${JSON.stringify(runtimePkg, null, 2)}\n`);
cpSync(path.join(repo, 'packages/db/migrations'), path.join(out, 'migrations'), { recursive: true });
const addon = path.join(repo, 'packages/native-darwin/build/Release/strukt_native.node');
if (!existsSync(addon)) throw new Error(`The native addon isn't built: ${addon}. Run pnpm install.`);
// Built for this Mac by `pnpm install`. Another Mac type needs `node-gyp rebuild --arch=<arch>`
// in packages/native-darwin first (pnpm release:local does it).
const addonArchs = execFileSync('lipo', ['-archs', addon], { encoding: 'utf8' }).trim().split(/\s+/);
if (!addonArchs.includes(TARGET_ARCH === 'x64' ? 'x86_64' : 'arm64'))
  throw new Error(
    `The native addon is built for ${addonArchs.join(' and ')}, not ${TARGET_ARCH}. Run node-gyp rebuild --arch=${TARGET_ARCH} in packages/native-darwin.`,
  );
// Spaces run the Agent SDK's own Claude Code, from its platform package for this Mac type.
if (
  copied.has('@anthropic-ai/claude-agent-sdk') &&
  !copied.has(`@anthropic-ai/claude-agent-sdk-darwin-${TARGET_ARCH}`)
)
  throw new Error(
    `@anthropic-ai/claude-agent-sdk-darwin-${TARGET_ARCH} isn't installed, so the app would ship without Claude Code. Run pnpm install (pnpm-workspace.yaml installs it on Apple silicon).`,
  );
mkdirSync(path.join(out, 'build/Release'), { recursive: true });
cpSync(addon, path.join(out, 'build/Release/strukt_native.node'));
// The calendars on this Mac (D36.14): its own addon, loaded by the app's main process.
const calendarAddon = path.join(repo, 'packages/native-darwin/build/Release/strukt_calendar.node');
if (!existsSync(calendarAddon))
  throw new Error(`The calendar addon isn't built: ${calendarAddon}. Run pnpm install.`);
cpSync(calendarAddon, path.join(out, 'build/Release/strukt_calendar.node'));
// node-pty ships its spawn-helper without the execute bit; terminals start through it.
const ptyHelper = path.join(out, `node_modules/node-pty/prebuilds/darwin-${TARGET_ARCH}/spawn-helper`);
if (!existsSync(ptyHelper))
  throw new Error(`node-pty's spawn-helper for ${TARGET_ARCH} is missing: ${ptyHelper}.`);
chmodSync(ptyHelper, 0o755);
mkdirSync(path.join(out, 'bin'), { recursive: true });
writeFileSync(path.join(out, 'bin/strukt'), launcherScript());
chmodSync(path.join(out, 'bin/strukt'), 0o755);
console.log(
  `runtime: ${Object.keys(ENTRIES).join(', ')} with ${copied.size} packages (${pruned} prebuilds for other systems left out), ${runtimePkg.version} build ${runtimePkg.build}, ${TARGET_ARCH}, ${runtimePkg.strukt.signed ? 'signed' : 'unsigned'}, in ${out}`,
);
