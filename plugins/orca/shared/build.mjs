// What every plugin's build shares: esbuild from the workspace, Strukt's packages read from their
// source (`@strukt/<package>/<file>` resolves to packages/<package>/src/<file>), the frames' React
// and UI kit, and the release rules (no source maps, nothing minified, so the code a user installs
// is the code they can read).
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

export const sharedDir = dirname(fileURLToPath(import.meta.url));
export const repo = resolve(sharedDir, '../../..');
const pkgs = join(repo, 'packages');

/** Tries file.ts, file.tsx, file/index.ts. */
function sourceFile(base) {
  for (const f of [`${base}.ts`, `${base}.tsx`, join(base, 'index.ts'), base])
    if (existsSync(f) && !f.endsWith('/')) return f;
  return null;
}

/**
 * `@strukt/<pkg>/<file>`: a file of a workspace package, from its source, or with
 * `@strukt/orca-shared/<file>` the plugins' shared code. The plugins never import an app. Bare package
 * names and the subpaths a package exports resolve as usual.
 */
export const struktSources = {
  name: 'strukt-sources',
  setup(b) {
    b.onResolve({ filter: /^@strukt\/[a-z-]+\/.+/ }, (a) => {
      const [, pkg, rest] = /^@strukt\/([a-z-]+)\/(.+)$/.exec(a.path);
      if (
        rest.endsWith('.css') ||
        rest === 'browser' ||
        rest === 'tokens' ||
        rest === 'bridge' ||
        rest === 'testing' ||
        rest === 'builder' ||
        rest === 'workflows'
      )
        return undefined;
      const root = pkg === 'orca-shared' ? join(sharedDir, 'src') : join(pkgs, pkg, 'src');
      const file = sourceFile(join(root, rest));
      return file ? { path: file } : undefined;
    });
  },
};

const release = process.env.STRUKT_RELEASE === '1';

/** Every file a build bundled, from esbuild's metafile, for the plugin's third-party notices. */
const bundled = new Set();
const collect = {
  name: 'collect-inputs',
  setup(b) {
    b.initialOptions.metafile = true;
    b.onEnd((r) => {
      for (const f of Object.keys(r.metafile?.inputs ?? {})) bundled.add(resolve(f));
    });
  },
};

/** The package a bundled file came from: its package.json folder under node_modules. */
function packageOf(file) {
  const i = file.lastIndexOf('/node_modules/');
  if (i < 0) return null;
  const rest = file.slice(i + '/node_modules/'.length).split('/');
  const name = rest[0].startsWith('@') ? `${rest[0]}/${rest[1]}` : rest[0];
  return join(file.slice(0, i), 'node_modules', name);
}

/**
 * Writes dist/THIRD_PARTY_NOTICES.md: every package the plugin's bundles include, with its license
 * text. Run after the builds (a release build collects what they bundled).
 */
export function writeNotices(here, name) {
  const dirs = [...new Set([...bundled].map(packageOf).filter(Boolean))].sort();
  const out = [
    `# Third-party notices`,
    '',
    `${name} bundles these packages. Each is used under its license, reproduced below.`,
    '',
  ];
  for (const dir of dirs) {
    let pkg;
    try {
      pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
    } catch {
      continue;
    }
    const license = typeof pkg.license === 'string' ? pkg.license : (pkg.license?.type ?? 'UNKNOWN');
    const file = readdirSync(dir).find((f) => /^(licen[cs]e|copying)(\.|$)/i.test(f));
    out.push(`## ${pkg.name} ${pkg.version}`, '', `License: ${license}`, '');
    if (file) out.push('```', readFileSync(join(dir, file), 'utf8').trim(), '```', '');
  }
  writeFileSync(join(here, 'dist', 'THIRD_PARTY_NOTICES.md'), out.join('\n'));
  return dirs.length;
}

/** A trusted worker: Node, ESM, with `require` for the CommonJS packages it bundles. */
export function workerOptions(entry, outfile, extra = {}) {
  return {
    entryPoints: [entry],
    outfile,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node24',
    sourcemap: release ? false : 'linked',
    minify: false,
    keepNames: true,
    external: ['node:*', 'orca', 'orca/*'],
    plugins: [struktSources, ...(release ? [collect] : [])],
    banner: {
      js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);",
    },
    logLevel: 'warning',
    ...extra,
  };
}

/** A frame (panel or custom editor): React, the UI kit and Strukt's screens, CSS modules included. */
export function frameOptions(entry, outdir, name, extra = {}) {
  return {
    entryPoints: [entry],
    outdir,
    entryNames: name,
    bundle: true,
    platform: 'browser',
    format: 'esm',
    target: 'es2022',
    minify: false,
    sourcemap: release ? false : 'linked',
    jsx: 'automatic',
    jsxImportSource: 'react',
    define: { 'process.env.NODE_ENV': '"production"' },
    loader: { '.module.css': 'local-css', '.css': 'css', '.svg': 'dataurl', '.woff2': 'dataurl' },
    plugins: [struktSources, ...(release ? [collect] : []), ...(extra.plugins ?? [])],
    external: ['orca', 'orca/*'],
    logLevel: 'warning',
    ...Object.fromEntries(Object.entries(extra).filter(([k]) => k !== 'plugins')),
  };
}

/** Builds a frame and copies its index.html next to the bundle. */
export async function buildFrame(here, srcHtml, entry, outdir, name, extra) {
  mkdirSync(join(here, outdir), { recursive: true });
  await esbuild.build(frameOptions(join(here, entry), join(here, outdir), name, extra));
  cpSync(join(here, srcHtml), join(here, outdir, 'index.html'));
}

export function clean(here) {
  rmSync(join(here, 'dist'), { recursive: true, force: true });
}

export { esbuild };
