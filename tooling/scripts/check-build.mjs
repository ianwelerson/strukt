#!/usr/bin/env node
/**
 * `node tooling/scripts/check-build.mjs <dmg> --version 0.9.1-alpha.1 [options]`: mounts a built
 * DMG and checks the app inside, the way the release workflow does before anything reaches a
 * release (docs/releasing.md). Exits 1 when any check fails.
 *
 *   --version <v>       the version the app must report (required)
 *   --build <commit>    the commit the runtime must report (its first 12 characters)
 *   --signed yes|no     whether this build should be signed (default: what the runtime says)
 *   --notarized yes|no  whether the app and the DMG should be notarized and stapled (default: no)
 *   --arch arm64|x64    the Mac type every binary in the app must run on (default: not checked)
 *   --timeout <s>       how long the app gets to start its engine (default: 90)
 *
 * The checks:
 *   1. Version. Info.plist and the runtime's package.json say the given version (and commit), and
 *      the bundle id is Strukt's. With --arch, every Mach-O file in the app runs on that Mac type.
 *   2. Signature. A signed build's signature covers the whole app (`codesign --deep --strict`),
 *      with a Developer ID and the hardened runtime. A notarized one passes Gatekeeper and has
 *      its ticket stapled, and so does its DMG. An unsigned build says so and skips only this.
 *   3. Engine. The app opens with an empty data folder of its own, starts its bundled engine, and
 *      the bundled `strukt` command reaches it and gets the same version and commit back.
 *
 * Nothing touches your own Strukt: the app runs with its own STRUKT_HOME, HOME and Electron
 * profile, and everything it started is stopped and removed afterwards, pass or fail.
 */
import { execFile, spawn } from 'node:child_process';
import {
  appendFileSync,
  closeSync,
  existsSync,
  lstatSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  rmSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const run = promisify(execFile);

/** Runs a command and returns { ok, out } with stdout and stderr together; never throws. */
async function sh(file, args, options = {}) {
  try {
    const { stdout, stderr } = await run(file, args, { maxBuffer: 32 * 1024 * 1024, ...options });
    return { ok: true, out: `${stdout}${stderr}`.trim() };
  } catch (error) {
    return { ok: false, out: `${error.stdout ?? ''}${error.stderr ?? ''}`.trim() || error.message };
  }
}

/** The app's bundle id (packagerConfig.appBundleId): updates check the new app has the same one. */
export const BUNDLE_ID = 'dev.strukt.app';

/** Mach-O CPU types, as `--arch` names them. */
const CPU_TYPES = new Map([
  [0x01000007, 'x64'],
  [0x0100000c, 'arm64'],
  [0x7, 'ia32'],
]);
const cpuName = (type) => CPU_TYPES.get(type >>> 0) ?? `cpu 0x${(type >>> 0).toString(16)}`;

/**
 * The Mac types a file's first bytes say it runs on: `['arm64']`, `['x64', 'arm64']` for a
 * universal file, or null for anything that isn't a Mach-O executable or library (object files
 * included: they never run).
 */
export function machOArchs(head) {
  if (head.length < 8) return null;
  const be = head.readUInt32BE(0);
  // Universal (fat) files: big endian, then one entry per arch (20 bytes, or 32 for fat64).
  if (be === 0xcafebabe || be === 0xcafebabf) {
    const count = head.readUInt32BE(4);
    // Java class files share 0xcafebabe; their "count" is a version number, far above this.
    if (count === 0 || count > 16) return null;
    const size = be === 0xcafebabe ? 20 : 32;
    const archs = [];
    for (let i = 0; i < count && 8 + i * size + 4 <= head.length; i++)
      archs.push(cpuName(head.readUInt32BE(8 + i * size)));
    return archs;
  }
  // Thin files, little endian on every Mac: 0xfeedface (32-bit) or 0xfeedfacf (64-bit).
  const le = head.readUInt32LE(0);
  if (le !== 0xfeedface && le !== 0xfeedfacf) return null;
  if (head.length >= 16 && head.readUInt32LE(12) === 0x1) return null; // MH_OBJECT
  return [cpuName(head.readUInt32LE(4))];
}

/** The binaries that don't run on `arch`, from `[{ file, archs }]`. Returns the problems. */
export function archProblems(binaries, arch) {
  const wrong = binaries.filter((b) => !b.archs.includes(arch));
  if (!binaries.length) return ['The app holds no binaries to check.'];
  if (!wrong.length) return [];
  const listed = wrong.slice(0, 10).map((b) => `${b.file} (${b.archs.join(', ')})`);
  if (wrong.length > 10) listed.push(`and ${wrong.length - 10} more`);
  return [`${wrong.length} of ${binaries.length} binaries don't run on ${arch}:`, ...listed];
}

/** Every Mach-O file under `dir` (links not followed), with the Mac types it runs on. */
export function listBinaries(dir) {
  const found = [];
  const head = Buffer.alloc(4096);
  const visit = (at) => {
    for (const entry of readdirSync(at, { withFileTypes: true })) {
      const full = path.join(at, entry.name);
      if (entry.isDirectory()) visit(full);
      else if (entry.isFile() && lstatSync(full).size >= 8) {
        const fd = openSync(full, 'r');
        let read;
        try {
          read = readSync(fd, head, 0, head.length, 0);
        } finally {
          closeSync(fd);
        }
        const archs = machOArchs(head.subarray(0, read));
        if (archs) found.push({ file: path.relative(dir, full), archs });
      }
    }
  };
  visit(dir);
  return found;
}

/** What the app says about its version, compared with what was asked for. Returns the problems. */
export function versionProblems({ plistVersion, bundleId, runtime }, { version, build }) {
  const problems = [];
  if (bundleId !== undefined && bundleId !== BUNDLE_ID)
    problems.push(`The bundle id is ${bundleId}, not ${BUNDLE_ID}.`);
  if (plistVersion !== version) problems.push(`Info.plist says ${plistVersion}, not ${version}.`);
  if (runtime.version !== version) problems.push(`The runtime says ${runtime.version}, not ${version}.`);
  const want = build?.trim().toLowerCase().slice(0, 12);
  if (want && runtime.build !== want)
    problems.push(`The runtime was built from ${runtime.build}, not ${want}.`);
  // A build made to update from a local test feed (ADR 0025) never ships.
  if (runtime.strukt?.testFeed === true || /^http:/.test(runtime.strukt?.updateUrl ?? ''))
    problems.push('The app updates from a local test feed. Build it without STRUKT_UPDATE_TEST_URL.');
  return problems;
}

/** What the engine's health says, compared with what was asked for. Returns the problems. */
export function engineProblems(health, { version, build }) {
  const problems = [];
  if (health?.ok !== true) problems.push('The engine did not answer its health check.');
  else {
    if (health.version !== version) problems.push(`The engine says ${health.version}, not ${version}.`);
    const want = build?.trim().toLowerCase().slice(0, 12);
    if (want && health.build !== want)
      problems.push(`The engine was built from ${health.build}, not ${want}.`);
  }
  return problems;
}

/** `yes`/`no`/`true`/`false`/`1`/`0` to a boolean; undefined when not given. */
export function yesNo(value, name) {
  if (value === undefined) return undefined;
  if (/^(yes|true|1)$/i.test(value)) return true;
  if (/^(no|false|0)$/i.test(value)) return false;
  throw new Error(`--${name} takes yes or no, not ${value}.`);
}

/** `--arch`: arm64 or x64; undefined when not given. */
export function archOption(value) {
  if (value === undefined) return undefined;
  if (value === 'arm64' || value === 'x64') return value;
  throw new Error(`--arch takes arm64 or x64, not ${value}.`);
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
  if (positional.length !== 1) throw new Error('Give one DMG: check-build.mjs <dmg> --version <v>');
  if (!options.version) throw new Error('Give the version the app must report: --version <v>.');
  return {
    dmg: path.resolve(positional[0]),
    version: options.version.replace(/^(mac-)?v/, ''),
    build: options.build,
    signed: yesNo(options.signed, 'signed'),
    arch: archOption(options.arch),
    notarized: yesNo(options.notarized, 'notarized') ?? false,
    timeoutMs: Number(options.timeout) * 1000,
  };
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

export class Report {
  failed = 0;
  lines = [];
  #line(mark, text) {
    this.lines.push(`${mark} ${text}`);
    process.stdout.write(`${mark} ${text}\n`);
  }
  pass(text) {
    this.#line('ok  ', text);
  }
  skip(text) {
    this.#line('skip', text);
  }
  fail(text, detail) {
    this.failed++;
    this.#line('FAIL', text);
    // codesign lists every nested part it checked; only the problems matter.
    const kept = detail
      ?.split('\n')
      .filter((l) => !/^--(prepared|validated):/.test(l))
      .join('\n');
    if (kept) process.stdout.write(`${kept.replace(/^/gm, '      ')}\n`);
    // An annotation on the run's page in GitHub Actions.
    if (process.env.GITHUB_ACTIONS) process.stdout.write(`::error::${text}\n`);
  }
}

const plistValue = (app, key) =>
  sh('/usr/bin/plutil', ['-extract', key, 'raw', path.join(app, 'Contents/Info.plist')]);

/** Version, commit and bundle id, then (with --arch) the Mac type of every binary. */
export async function checkVersion(app, options, report) {
  const plist = await plistValue(app, 'CFBundleShortVersionString');
  const bundleId = await plistValue(app, 'CFBundleIdentifier');
  const runtimeFile = path.join(app, 'Contents/Resources/runtime/package.json');
  if (!plist.ok || !existsSync(runtimeFile)) {
    report.fail('The app has no version to read.', plist.ok ? `${runtimeFile} is missing.` : plist.out);
    return null;
  }
  const runtime = JSON.parse(readFileSync(runtimeFile, 'utf8'));
  const problems = versionProblems(
    { plistVersion: plist.out, bundleId: bundleId.ok ? bundleId.out : '(none)', runtime },
    options,
  );
  if (problems.length) report.fail('The version or bundle id does not match.', problems.join('\n'));
  else
    report.pass(
      `Version ${options.version}${options.build ? `, built from ${runtime.build}` : ''}, bundle id ${BUNDLE_ID}.`,
    );
  if (options.arch) {
    const binaries = listBinaries(app);
    const wrong = archProblems(binaries, options.arch);
    if (wrong.length) report.fail(`Not every binary runs on ${options.arch}.`, wrong.join('\n'));
    else report.pass(`All ${binaries.length} binaries run on ${options.arch}.`);
  }
  return runtime;
}

async function checkSignature(app, dmg, runtime, options, report) {
  const signed = runtime?.strukt?.signed === true;
  if (options.signed !== undefined && options.signed !== signed) {
    report.fail(
      options.signed
        ? 'This build should be signed, but the app says it is unsigned.'
        : 'This build should be unsigned, but the app says it is signed.',
    );
    return;
  }
  if (!signed) {
    report.skip('Unsigned test build: the signature check is skipped.');
    return;
  }
  const verify = await sh('/usr/bin/codesign', ['--verify', '--deep', '--strict', '--verbose=2', app]);
  if (verify.ok) report.pass('The signature covers the whole app.');
  else report.fail('The signature does not cover the whole app.', verify.out);
  const details = await sh('/usr/bin/codesign', ['-dvv', app]);
  if (!/^Authority=Developer ID Application: /m.test(details.out))
    report.fail('The app is not signed with a Developer ID Application certificate.', details.out);
  else if (!/flags=0x[0-9a-f]*\(.*runtime.*\)/.test(details.out))
    report.fail('The app is signed without the hardened runtime.', details.out);
  else report.pass('Signed with a Developer ID and the hardened runtime.');
  // Today (D36.14): the hardened runtime needs the calendars entitlement for the prompt to show,
  // and Info.plist says why it asks.
  const ent = await sh('/usr/bin/codesign', ['-d', '--entitlements', ':-', app]);
  const why = await plistValue(app, 'NSCalendarsFullAccessUsageDescription');
  if (!ent.out.includes('com.apple.security.personal-information.calendars'))
    report.fail('The app is signed without the calendars entitlement.', ent.out);
  else if (!why.ok || !why.out.trim()) report.fail('Info.plist says nothing about why it reads calendars.');
  else report.pass('The calendars entitlement and its reason are in place.');

  if (!options.notarized) {
    report.skip('Not notarized: the Gatekeeper and stapling checks are skipped.');
    return;
  }
  const checks = [
    ['Gatekeeper accepts the app.', '/usr/sbin/spctl', ['--assess', '--type', 'execute', '--verbose=2', app]],
    ["The app's notarization ticket is stapled.", '/usr/bin/xcrun', ['stapler', 'validate', app]],
    ['The DMG is signed.', '/usr/bin/codesign', ['--verify', '--strict', '--verbose=2', dmg]],
    [
      'Gatekeeper accepts the DMG.',
      '/usr/sbin/spctl',
      ['--assess', '--type', 'open', '--context', 'context:primary-signature', '--verbose=2', dmg],
    ],
    ["The DMG's notarization ticket is stapled.", '/usr/bin/xcrun', ['stapler', 'validate', dmg]],
  ];
  for (const [text, file, args] of checks) {
    const result = await sh(file, args);
    if (result.ok) report.pass(text);
    else report.fail(text.replace(/\.$/, ': no.'), result.out);
  }
}

async function checkEngine(app, options, report) {
  // Short: the engine's socket path must stay under 104 characters.
  const home = mkdtempSync('/tmp/strukt-check-');
  const launcher = path.join(app, 'Contents/Resources/runtime/bin/strukt');
  const env = {
    ...process.env,
    STRUKT_HOME: home,
    // The app links the `strukt` command under HOME: this one, not yours.
    HOME: home,
    // No editor server to unpack, no update checks.
    STRUKT_PREPARE_EDITOR: '0',
    STRUKT_UPDATES: 'off',
  };
  for (const name of [
    'STRUKT_DAEMON_ENTRY',
    'STRUKT_TUI_ENTRY',
    'STRUKT_EDITOR_SERVER_DIR',
    'ELECTRON_RUN_AS_NODE',
  ])
    delete env[name];
  const strukt = (...args) => sh(launcher, args, { env, timeout: 30_000 });

  let output = '';
  const child = spawn(
    path.join(app, 'Contents/MacOS/Strukt'),
    [`--user-data-dir=${path.join(home, 'electron')}`],
    {
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  child.stdout.on('data', (d) => (output += d));
  child.stderr.on('data', (d) => (output += d));
  let exited = null;
  child.on('exit', (code, signal) => (exited = signal ?? code));
  child.on('error', (error) => (exited = error.message));

  try {
    const deadline = Date.now() + options.timeoutMs;
    let health = null;
    while (Date.now() < deadline && exited === null) {
      if (existsSync(path.join(home, 'daemon.json'))) {
        const status = await strukt('status', '--json');
        if (status.ok) {
          health = JSON.parse(status.out);
          break;
        }
      }
      await sleep(1000);
    }
    if (exited !== null) {
      report.fail(`The app quit on its own (${exited}) before its engine answered.`, output.slice(-4000));
      return;
    }
    if (!health) {
      report.fail(
        `The app's engine did not answer within ${options.timeoutMs / 1000} s.`,
        output.slice(-4000),
      );
      return;
    }
    report.pass(`The app opened and started its engine (pid ${health.pid}).`);
    const problems = engineProblems(health, options);
    if (problems.length) report.fail("The engine's version does not match.", problems.join('\n'));
    else report.pass(`The bundled strukt command reaches the engine, version ${health.version}.`);
    // Still running after its engine started: it didn't open and crash.
    await sleep(2000);
    if (exited !== null)
      report.fail(`The app quit on its own (${exited}) after it opened.`, output.slice(-4000));
    else report.pass('The app keeps running.');
  } finally {
    if (exited === null) child.kill('SIGTERM');
    for (let i = 0; i < 20 && exited === null; i++) await sleep(500);
    if (exited === null) child.kill('SIGKILL');
    // The engine outlives the app by design: stop it, then make sure.
    await strukt('daemon', 'stop');
    try {
      const { pid } = JSON.parse(readFileSync(path.join(home, 'daemon.json'), 'utf8'));
      if (pid && alive(pid)) process.kill(pid, 'SIGKILL');
    } catch {
      // Stopped and gone.
    }
    rmSync(home, { recursive: true, force: true });
  }
}

/** Mounts the DMG read-only, runs `fn` on the app inside, and always detaches it. */
async function withMountedDmg(dmg, fn) {
  const mount = mkdtempSync('/tmp/strukt-dmg-');
  const attach = await sh('/usr/bin/hdiutil', [
    'attach',
    dmg,
    '-readonly',
    '-nobrowse',
    '-noautoopen',
    '-noverify',
    '-mountpoint',
    mount,
  ]);
  if (!attach.ok) {
    rmSync(mount, { recursive: true, force: true });
    throw new Error(`Could not mount ${dmg}:\n${attach.out}`);
  }
  const detach = async () => {
    const plain = await sh('/usr/bin/hdiutil', ['detach', mount]);
    if (!plain.ok) await sh('/usr/bin/hdiutil', ['detach', mount, '-force']);
    rmSync(mount, { recursive: true, force: true });
  };
  try {
    const apps = readdirSync(mount).filter((f) => f.endsWith('.app'));
    if (apps.length !== 1) throw new Error(`The DMG should hold one app; it holds ${apps.length}.`);
    return await fn(path.join(mount, apps[0]));
  } finally {
    await detach();
  }
}

export async function checkBuild(options) {
  if (!existsSync(options.dmg)) throw new Error(`No DMG at ${options.dmg}.`);
  const report = new Report();
  process.stdout.write(`Checking ${path.basename(options.dmg)}\n`);
  await withMountedDmg(options.dmg, async (app) => {
    const runtime = await checkVersion(app, options, report);
    await checkSignature(app, options.dmg, runtime, options, report);
    await checkEngine(app, options, report);
  });
  return report;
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
    const report = await checkBuild(options);
    const summary = process.env.GITHUB_STEP_SUMMARY;
    if (summary) {
      appendFileSync(
        summary,
        `### ${path.basename(options.dmg)}\n\n\`\`\`\n${report.lines.join('\n')}\n\`\`\`\n\n`,
      );
    }
    if (report.failed) {
      process.stdout.write(
        `\n${report.failed} check${report.failed === 1 ? '' : 's'} failed. This build must not ship.\n`,
      );
      process.exit(1);
    }
    process.stdout.write('\nEvery check passed.\n');
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exit(1);
  }
}
