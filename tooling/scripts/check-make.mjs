#!/usr/bin/env node
/**
 * `node tooling/scripts/check-make.mjs apps/desktop/out/make --arch arm64 --version 0.9.1-alpha.1
 * [--build <commit>] [--signed yes|no] [--notarized yes|no]`: the checks every build passes before
 * it can ship, run by the release workflow on each Mac and by `pnpm release:local` for both
 * (docs/releasing.md). Exits 1 when any check fails.
 *
 *   1. The DMG, `Strukt-<version>-<arch>.dmg`: everything `check-build.mjs` checks (version,
 *      commit, bundle id, the Mac type of every binary, the signature, and that the app opens and
 *      its engine answers).
 *   2. The ZIP updates install from, `Strukt-darwin-<arch>-<version>.zip`: the same version, bundle
 *      id and Mac type, and a signature that covers the whole app (Developer ID when signed, ad
 *      hoc otherwise: unsigned builds check their updates with `codesign --verify` too).
 */
import { execFile } from 'node:child_process';
import { appendFileSync, existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { archOption, checkBuild, checkVersion, Report, yesNo } from './check-build.mjs';

const run = promisify(execFile);

/** The names forge's makers give a version's files for one Mac type. */
export const makeNames = (version, arch) => ({
  dmg: `Strukt-${version}-${arch}.dmg`,
  zip: `Strukt-darwin-${arch}-${version}.zip`,
});

/** Every file under `dir` whose name is `name`. */
export function findAll(dir, name) {
  const found = [];
  if (!existsSync(dir)) return found;
  const visit = (at) => {
    for (const entry of readdirSync(at, { withFileTypes: true })) {
      const full = path.join(at, entry.name);
      if (entry.isDirectory()) visit(full);
      else if (entry.isFile() && entry.name === name) found.push(full);
    }
  };
  visit(dir);
  return found.sort();
}

/** The DMG and ZIP of one version and Mac type in a make folder. Throws unless there is one of each. */
export function findMade(dir, version, arch) {
  const names = makeNames(version, arch);
  const pick = (name) => {
    const found = findAll(dir, name);
    if (found.length !== 1)
      throw new Error(`Expected one ${name} in ${dir}, found ${found.length}. Build it first.`);
    return found[0];
  };
  return { dmg: pick(names.dmg), zip: pick(names.zip) };
}

export function parseArgs(argv) {
  const options = { timeout: '90' };
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith('--')) positional.push(arg);
    else {
      const [name, inline] = arg.slice(2).split('=', 2);
      options[name] = inline ?? argv[++i];
    }
  }
  if (positional.length !== 1)
    throw new Error('Give the make folder: check-make.mjs <out/make> --arch <arch>');
  if (!options.version) throw new Error('Give the version the app must report: --version <v>.');
  const arch = archOption(options.arch);
  if (!arch) throw new Error('Give the Mac type: --arch arm64 or --arch x64.');
  return {
    dir: path.resolve(positional[0]),
    version: options.version.replace(/^(mac-)?v/, ''),
    build: options.build,
    arch,
    signed: yesNo(options.signed, 'signed'),
    notarized: yesNo(options.notarized, 'notarized') ?? false,
    timeoutMs: Number(options.timeout) * 1000,
  };
}

async function checkZip(zip, options, report) {
  const unpacked = mkdtempSync(path.join(tmpdir(), 'strukt-zip-'));
  try {
    await run('/usr/bin/ditto', ['-x', '-k', zip, unpacked]);
    const app = path.join(unpacked, 'Strukt.app');
    if (!existsSync(app)) {
      report.fail("The ZIP doesn't hold Strukt.app.");
      return;
    }
    const runtime = await checkVersion(app, options, report);
    const signed = runtime?.strukt?.signed === true;
    try {
      await run('/usr/bin/codesign', ['--verify', '--deep', '--strict', app]);
      report.pass(
        signed
          ? "The ZIP's app signature covers the whole app."
          : "The ZIP's app passes codesign --verify (ad hoc, as unsigned updates check it).",
      );
    } catch (error) {
      report.fail("The ZIP's app signature does not cover the whole app.", String(error.stderr ?? error));
    }
  } finally {
    rmSync(unpacked, { recursive: true, force: true });
  }
}

/** Checks one Mac type's DMG and ZIP. Returns the reports, DMG first. */
export async function checkMake(options) {
  const { dmg, zip } = findMade(options.dir, options.version, options.arch);
  const dmgReport = await checkBuild({ ...options, dmg });
  process.stdout.write(`Checking ${path.basename(zip)}\n`);
  const zipReport = new Report();
  await checkZip(zip, options, zipReport);
  return { dmg, zip, reports: [dmgReport, zipReport] };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  let options;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exit(2);
  }
  try {
    const { dmg, zip, reports } = await checkMake(options);
    const summary = process.env.GITHUB_STEP_SUMMARY;
    if (summary)
      for (const [file, report] of [
        [dmg, reports[0]],
        [zip, reports[1]],
      ])
        appendFileSync(
          summary,
          `### ${path.basename(file)}\n\n\`\`\`\n${report.lines.join('\n')}\n\`\`\`\n\n`,
        );
    const failed = reports.reduce((n, r) => n + r.failed, 0);
    if (failed) {
      process.stdout.write(`\n${failed} check${failed === 1 ? '' : 's'} failed. This build must not ship.\n`);
      process.exit(1);
    }
    process.stdout.write(`\nEvery check passed for ${options.arch}.\n`);
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exit(1);
  }
}
