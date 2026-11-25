// Fetches the pinned editor server (VSCodium REH) tarball for this Mac into
// packages/editor/editor-server/, verified by sha256, so development and packaging never wait
// for it later. Runs from the root `postinstall`; offline or on another OS it says so and exits 0.
//
//   node packages/editor/scripts/fetch-reh.mjs [--arch=arm64|x64|all] [--require]
//
// --require (packaging): exits 1 unless every asked-for tarball is here and matches its
// checksum, so a release never ships without the editor server.
// STRUKT_SKIP_EDITOR_FETCH=1 skips the download (with --require it still checks what's here).
import { createHash } from 'node:crypto';
import { createReadStream, existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { EDITOR_PIN } from '../src/pin.ts';

const here = dirname(fileURLToPath(import.meta.url));
const dir = join(here, '..', 'editor-server');
const flag = process.argv.find((a) => a.startsWith('--arch='))?.split('=')[1];
const archs = flag === 'all' ? ['arm64', 'x64'] : [flag ?? process.arch];
const required = process.argv.includes('--require');

async function sha256(file) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

const fileFor = (build) => join(dir, build.url.split('/').pop());

async function present(arch) {
  const build = EDITOR_PIN.reh.builds[arch];
  if (!build) return false;
  const file = fileFor(build);
  return existsSync(file) && (await sha256(file)) === build.sha256;
}

async function fetchOne(arch) {
  const build = EDITOR_PIN.reh.builds[arch];
  if (!build) return console.log(`editor server: no build for ${arch}, skipped`);
  const file = fileFor(build);
  if (await present(arch)) {
    return console.log(`editor server: ${arch} ${EDITOR_PIN.reh.version} already here`);
  }
  mkdirSync(dir, { recursive: true });
  const partial = `${file}.partial`;
  const response = await fetch(build.url, { redirect: 'follow' });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  writeFileSync(partial, Buffer.from(await response.arrayBuffer()));
  if ((await sha256(partial)) !== build.sha256) {
    rmSync(partial, { force: true });
    throw new Error("the download doesn't match its checksum");
  }
  renameSync(partial, file);
  console.log(`editor server: fetched ${arch} ${EDITOR_PIN.reh.version}`);
}

if (process.env.STRUKT_SKIP_EDITOR_FETCH === '1') {
  console.log('editor server: fetch skipped (STRUKT_SKIP_EDITOR_FETCH=1)');
} else if (process.platform !== 'darwin' && !flag) {
  console.log('editor server: only macOS builds are pinned, skipped');
} else {
  for (const arch of archs) {
    try {
      await fetchOne(arch);
    } catch (error) {
      // Offline installs still work: the app downloads it on first use instead.
      console.warn(
        `editor server: couldn't fetch ${arch} (${error instanceof Error ? error.message : error})${required ? '' : '; the app downloads it on first use'}`,
      );
    }
  }
}

if (required) {
  const missing = [];
  for (const arch of archs) if (!(await present(arch))) missing.push(arch);
  if (missing.length) {
    console.error(
      `editor server: the ${missing.join(' and ')} tarball is missing from ${dir}. A release must ship it. Run \`pnpm editor:fetch --arch=${missing.length > 1 ? 'all' : missing[0]}\` online, then package again.`,
    );
    process.exit(1);
  }
}
