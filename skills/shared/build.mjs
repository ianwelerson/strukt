// What every skill's build shares: esbuild from the workspace, Strukt's packages read from their
// source (`@strukt/<package>/<file>` resolves to packages/<package>/src/<file>), the narrow
// `@strukt/shared` for browser pages, the release rules (no source maps, nothing minified, so the
// code a developer installs is the code they can read) and the third-party notices.
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

export const sharedDir = dirname(fileURLToPath(import.meta.url));
export const repo = resolve(sharedDir, '../..');
const pkgs = join(repo, 'packages');
const shims = {
  browser: join(sharedDir, 'src/shims/shared.ts'),
  node: join(sharedDir, 'src/shims/shared-node.ts'),
};

/** Tries file.ts, file.tsx, file/index.ts. */
function sourceFile(base) {
  for (const f of [`${base}.ts`, `${base}.tsx`, join(base, 'index.ts'), base])
    if (existsSync(f) && !f.endsWith('/')) return f;
  return null;
}

/**
 * `@strukt/<pkg>/<file>`: a file of a workspace package, from its source, or with
 * `@strukt/skills-shared/<file>` the skills' shared code. `@strukt/shared` and
 * `@strukt/shared/browser` resolve to a narrow shim: for a page the zod-free parts, for a script
 * the dashboard spec and errors. The logger, paths and settings never come along.
 */
export function struktSources({ target = 'node' } = {}) {
  return {
    name: 'strukt-sources',
    setup(b) {
      b.onResolve({ filter: /^@strukt\/shared(\/browser)?$/ }, () => ({ path: shims[target] }));
      b.onResolve({ filter: /^@strukt\/[a-z-]+\/.+/ }, (a) => {
        const [, pkg, rest] = /^@strukt\/([a-z-]+)\/(.+)$/.exec(a.path);
        if (rest === 'browser' || rest === 'build') return undefined;
        const root = pkg === 'skills-shared' ? join(sharedDir, 'src') : join(pkgs, pkg, 'src');
        if (rest.endsWith('.css'))
          return existsSync(join(root, rest)) ? { path: join(root, rest) } : undefined;
        const file = sourceFile(join(root, rest));
        return file ? { path: file } : undefined;
      });
    },
  };
}

/** Every file a build bundled, for the notices. */
export function collector() {
  const files = new Set();
  return {
    files,
    plugin: {
      name: 'collect-inputs',
      setup(b) {
        b.initialOptions.metafile = true;
        b.onEnd((r) => {
          for (const f of Object.keys(r.metafile?.inputs ?? {})) files.add(resolve(f));
        });
      },
    },
  };
}

/** The package a bundled file came from: its package.json folder under node_modules. */
function packageOf(file) {
  const i = file.lastIndexOf('/node_modules/');
  if (i < 0) return null;
  const rest = file.slice(i + '/node_modules/'.length).split('/');
  const name = rest[0].startsWith('@') ? `${rest[0]}/${rest[1]}` : rest[0];
  return join(file.slice(0, i), 'node_modules', name);
}

/** The third-party packages among the bundled files, by name and version. */
export function bundledPackages(files) {
  const out = [];
  for (const dir of [...new Set([...files].map(packageOf).filter(Boolean))].sort()) {
    try {
      const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
      out.push({ dir, name: pkg.name, version: pkg.version, license: pkg.license });
    } catch {
      // not a package folder
    }
  }
  return out;
}

/** Writes THIRD_PARTY_NOTICES.md: every bundled package with its license text. */
export function writeNotices(file, title, files) {
  const out = [
    `# Third-party notices`,
    '',
    `${title} bundles these packages. Each is used under its license, reproduced below.`,
    '',
  ];
  const list = bundledPackages(files);
  for (const p of list) {
    const license = typeof p.license === 'string' ? p.license : (p.license?.type ?? 'UNKNOWN');
    const text = readdirSync(p.dir).find((f) => /^(licen[cs]e|copying)(\.|$)/i.test(f));
    out.push(`## ${p.name} ${p.version}`, '', `License: ${license}`, '');
    if (text) out.push('```', readFileSync(join(p.dir, text), 'utf8').trim(), '```', '');
  }
  writeFileSync(file, out.join('\n'));
  return list;
}

/** A browser page script: one IIFE, React and the UI kit's widgets, CSS modules to one stylesheet. */
export function pageOptions(entry, outfile, extra = {}) {
  return {
    entryPoints: [entry],
    outfile,
    bundle: true,
    platform: 'browser',
    format: 'iife',
    target: 'es2022',
    minify: false,
    sourcemap: false,
    legalComments: 'none',
    jsx: 'automatic',
    jsxImportSource: 'react',
    define: { 'process.env.NODE_ENV': '"production"' },
    loader: { '.module.css': 'local-css', '.css': 'css', '.svg': 'dataurl', '.woff2': 'dataurl' },
    logLevel: 'warning',
    ...extra,
    plugins: [struktSources({ target: 'browser' }), ...(extra.plugins ?? [])],
  };
}

/** A script the skill runs with Node 20 or newer, nothing installed: one ESM file. */
export function scriptOptions(entry, outfile, extra = {}) {
  return {
    entryPoints: [entry],
    outfile,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node20',
    minify: false,
    sourcemap: false,
    legalComments: 'none',
    external: ['node:*'],
    banner: {
      js: "#!/usr/bin/env node\nimport { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);",
    },
    logLevel: 'warning',
    ...extra,
    plugins: [struktSources(), ...(extra.plugins ?? [])],
  };
}

export { esbuild };
