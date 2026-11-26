/**
 * `pnpm release:local 0.9.1-alpha.1`: releases a version from this Mac, without GitHub's runners
 * (ADR 0037, docs/releasing.md#releasing-from-this-mac). In order, stopping at the first failure:
 *
 *   1. The checks `pnpm release` makes: the version, its CHANGELOG.md section, on main, nothing
 *      uncommitted, main the same as origin/main, and the tag free or already on this commit.
 *      Then what this Mac needs: Apple silicon (the build's check opens the app), gh signed in,
 *      the AWS CLI and the R2 credentials (the Keychain or the environment).
 *   2. The tested services' checks (`pnpm release:services`), with GitHub's token from `gh auth
 *      token`. A tag already on this commit keeps the results in its message instead.
 *   3. Builds the Apple silicon app (ADR 0060: no Intel build since 0.9.0-alpha.15) with VERSION,
 *      STRUKT_BUILD_ID and STRUKT_UPDATE_REPO as the release workflow sets them.
 *   4. Checks each build with tooling/scripts/check-make.mjs, as the workflow does.
 *   5. Writes SHA256SUMS.txt next to copies of the DMGs and ZIPs in apps/desktop/out/release/<v>.
 *   6. Tags this commit and pushes the tag, unless it is already there. No build starts on GitHub.
 *   7. Makes the GitHub release with those files: a test version publishes as a prerelease, a
 *      stable one waits as a draft. An existing release only gets the files it is missing.
 *   8. Uploads to R2 with infra/downloads/scripts/upload.ts. A draft waits until it is published.
 *   9. Prints the release link and what downloads.strukt.app now serves.
 *
 *   --dry-run         make every check and print the plan; build, tag, publish and upload nothing
 *   --skip-build      reuse the DMGs and ZIPs already in apps/desktop/out/make (they are checked again)
 *   --yes             don't ask before starting
 *   --read-only       run only the service checks that write nothing and spend no tokens
 *   --skip-services   don't run the service checks, and say so in the notes
 *
 * Secrets never reach the output: R2's keys go only to the upload's environment, and everything a
 * command prints back is cleaned of them first.
 */
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  createReadStream,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createInterface as readLines } from 'node:readline';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { redactText } from '../../packages/shared/src/log';
// @ts-expect-error: a plain ESM script with no types.
import { findMade, makeNames } from './check-make.mjs';
// @ts-expect-error: a plain ESM script with no types.
import * as notes from './release-notes.mjs';

const { channel, macTag, notCheckedSection, parseVersion, releaseNotes, releaseProblems, servicesSection } =
  notes as {
    channel: (version: string) => 'test' | 'stable';
    macTag: (version: string, legacyTagExists?: boolean) => string;
    notCheckedSection: (why: string) => string;
    parseVersion: (input: unknown) => string | null;
    releaseNotes: (changelog: string, version: string) => string;
    releaseProblems: (state: RepoState & { version: string; changelog: string; tag?: string }) => string[];
    servicesSection: (tagMessage: string) => string;
  };

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const MAKE_DIR = 'apps/desktop/out/make';
/** Apple silicon only (ADR 0060). 0.9.0-alpha.15 was the last release with an Intel build. */
export const BUILD_ARCHES = ['arm64'] as const;
export type Arch = (typeof BUILD_ARCHES)[number];
export const DOWNLOADS = 'https://downloads.strukt.app';

/** The Keychain item that holds the R2 credentials, one account per name. */
export const R2_KEYCHAIN_SERVICE = 'strukt-release';
/** Strukt's Cloudflare account. Not a secret (docs/releasing.md), so it is the default. */
export const R2_DEFAULT_ACCOUNT_ID = '90340d0ffa99b80a4e7c88541ea7a6d8';
export const R2_NAMES = ['R2_ACCOUNT_ID', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY'] as const;
export type R2Name = (typeof R2_NAMES)[number];

// ---------------------------------------------------------------------------------------------
// Options

export interface Options {
  version: string;
  dryRun: boolean;
  skipBuild: boolean;
  yes: boolean;
  readOnly: boolean;
  skipServices: boolean;
}

const FLAGS = ['--dry-run', '--skip-build', '--yes', '--read-only', '--skip-services'];

export function parseOptions(argv: string[]): Options {
  const unknown = argv.filter((a) => a.startsWith('-') && !FLAGS.includes(a));
  if (unknown.length) throw new Error(`Unknown option ${unknown.join(', ')}. Options: ${FLAGS.join(' ')}.`);
  const given = argv.filter((a) => !a.startsWith('-'));
  if (given.length !== 1) throw new Error('Give one version: pnpm release:local 0.9.1-alpha.1');
  const version = parseVersion(given[0]);
  if (!version) throw new Error(`${given[0]} is not a version like 0.9.1 or 0.9.1-alpha.1.`);
  return {
    version,
    dryRun: argv.includes('--dry-run'),
    skipBuild: argv.includes('--skip-build'),
    yes: argv.includes('--yes'),
    readOnly: argv.includes('--read-only'),
    skipServices: argv.includes('--skip-services'),
  };
}

// ---------------------------------------------------------------------------------------------
// Running commands

export interface Result {
  status: number | null;
  stdout: string;
  stderr: string;
}
export interface RunOptions {
  env?: NodeJS.ProcessEnv;
  cwd?: string;
}
/** Runs a command to completion and returns what it printed. Never throws. */
export type Run = (cmd: string, args: string[], options?: RunOptions) => Result;

export const runSync: Run = (cmd, args, options = {}) => {
  const r = spawnSync(cmd, args, {
    cwd: options.cwd ?? REPO,
    env: options.env ?? process.env,
    encoding: 'utf8',
    maxBuffer: 64 << 20,
  });
  return {
    status: r.error ? null : r.status,
    stdout: (r.stdout ?? '').trim(),
    stderr: (r.stderr ?? r.error?.message ?? '').trim(),
  };
};

/** Runs a long step with its output shown as it comes, cleaned of secrets. Resolves to its exit code. */
function stream(cmd: string, args: string[], redactor: Redactor, options: RunOptions = {}): Promise<number> {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, {
      cwd: options.cwd ?? REPO,
      env: options.env ?? process.env,
      stdio: ['inherit', 'pipe', 'pipe'],
    });
    const pipe = (from: NodeJS.ReadableStream, to: NodeJS.WriteStream) => {
      const lines = readLines({ input: from, crlfDelay: Infinity });
      lines.on('line', (line) => to.write(`${redactor.clean(line)}\n`));
    };
    pipe(child.stdout, process.stdout);
    pipe(child.stderr, process.stderr);
    child.on('error', (error) => {
      process.stderr.write(`${redactor.clean(error.message)}\n`);
      resolve(1);
    });
    child.on('close', (code) => resolve(code ?? 1));
  });
}

// ---------------------------------------------------------------------------------------------
// Secrets

/**
 * Keeps secrets out of everything printed. Known values are replaced wherever they appear, and
 * text from other commands also loses anything shaped like a key (packages/shared redactText).
 */
export class Redactor {
  readonly #values = new Set<string>();

  add(value: string | undefined): void {
    if (value && value.trim().length >= 6) this.#values.add(value.trim());
  }

  /** Known values only: safe for our own lines, which print checksums and commits. */
  values(text: string): string {
    let out = text;
    for (const v of [...this.#values].sort((a, b) => b.length - a.length))
      out = out.split(v).join('[redacted]');
    return out;
  }

  /** Known values and anything shaped like a key: for what other commands print. */
  clean(text: string): string {
    return redactText(this.values(text));
  }
}

export type CredentialSource = 'environment' | 'Keychain' | 'default' | 'missing';
export interface R2Credentials {
  values: Partial<Record<R2Name, string>>;
  sources: Record<R2Name, CredentialSource>;
  missing: R2Name[];
}

/**
 * The R2 credentials: each from the environment, else the Keychain (`security
 * find-generic-password -s strukt-release -a <name> -w`), and the account id from its default.
 * The values stay in the result's `values`, never in its other fields.
 */
export function readR2Credentials(env: NodeJS.ProcessEnv, run: Run): R2Credentials {
  const values: Partial<Record<R2Name, string>> = {};
  const sources = {} as Record<R2Name, CredentialSource>;
  for (const name of R2_NAMES) {
    const fromEnv = env[name]?.trim();
    if (fromEnv) {
      values[name] = fromEnv;
      sources[name] = 'environment';
      continue;
    }
    const keychain = run('security', ['find-generic-password', '-s', R2_KEYCHAIN_SERVICE, '-a', name, '-w']);
    if (keychain.status === 0 && keychain.stdout.trim()) {
      values[name] = keychain.stdout.trim();
      sources[name] = 'Keychain';
    } else if (name === 'R2_ACCOUNT_ID') {
      values[name] = R2_DEFAULT_ACCOUNT_ID;
      sources[name] = 'default';
    } else sources[name] = 'missing';
  }
  if (values.R2_ACCOUNT_ID && !/^[0-9a-f]{32}$/.test(values.R2_ACCOUNT_ID)) {
    delete values.R2_ACCOUNT_ID;
    sources.R2_ACCOUNT_ID = 'missing';
  }
  return { values, sources, missing: R2_NAMES.filter((n) => sources[n] === 'missing') };
}

/** How to add missing R2 credentials to the Keychain, once. */
export function r2SetupHelp(missing: readonly R2Name[]): string {
  const lines = [
    'The upload to downloads.strukt.app needs an R2 API token. Once:',
    '',
    '  1. In Cloudflare: R2 Object Storage › Manage API tokens › Create API token.',
    '     Permissions: Object Read & Write. Apply it to the strukt bucket only. Create it.',
    '  2. Copy its Access Key ID and Secret Access Key, then run each line below.',
    '     security asks for the value (paste it), so it never lands in your shell history:',
    '',
  ];
  for (const name of missing)
    lines.push(`     security add-generic-password -U -s ${R2_KEYCHAIN_SERVICE} -a ${name} -w`);
  lines.push(
    '',
    '  Or set R2_ACCESS_KEY_ID and R2_SECRET_ACCESS_KEY in the environment for one run.',
    `  The account id defaults to ${R2_DEFAULT_ACCOUNT_ID} (R2_ACCOUNT_ID overrides it).`,
  );
  return lines.join('\n');
}

// ---------------------------------------------------------------------------------------------
// Checks

export interface RepoState {
  branch: string;
  dirty: boolean;
  head: string;
  originMain: string;
  tagCommit: string | null;
}

export interface Check {
  ok: boolean;
  text: string;
  /** What to do about it, when it failed. */
  fix?: string;
}

/** The repo's state for a release of `tag`, after fetching origin's main and tags. */
export function readRepo(run: Run, tag: string): RepoState & { fetched: boolean; tagOnOrigin: boolean } {
  const git = (...args: string[]) => run('git', args).stdout;
  const fetched = run('git', ['fetch', '--quiet', '--tags', 'origin']).status === 0;
  const tagCommit = git('tag', '--list', tag) ? git('rev-list', '-n', '1', tag) : null;
  return {
    fetched,
    branch: git('rev-parse', '--abbrev-ref', 'HEAD'),
    dirty: Boolean(git('status', '--porcelain')),
    head: git('rev-parse', 'HEAD'),
    originMain: git('rev-parse', 'origin/main'),
    tagCommit: tagCommit || null,
    tagOnOrigin: Boolean(git('ls-remote', '--tags', 'origin', `refs/tags/${tag}`)),
  };
}

export interface Machine {
  platform: NodeJS.Platform;
  arch: string;
  env: NodeJS.ProcessEnv;
  run: Run;
}

/** What this Mac needs to build, publish and upload. Also returns the repo name and R2 credentials. */
export function machineChecks(m: Machine, options: Options) {
  const checks: Check[] = [];
  const ok = (text: string) => checks.push({ ok: true, text });
  const bad = (text: string, fix?: string) => checks.push({ ok: false, text, fix });

  if (m.platform !== 'darwin')
    bad('This is not a Mac.', 'Release from a Mac: the apps are built and opened here.');
  else ok('A Mac.');

  if (m.env.APPLE_SIGNING_IDENTITY?.trim())
    bad(
      'APPLE_SIGNING_IDENTITY is set, but a release from this Mac is an unsigned test build.',
      'Unset it. Signed and notarized releases need the GitHub release workflow (ADR 0037 says how to turn it back on).',
    );
  else ok('Unsigned test build: no signing identity set.');

  let repo: string | null = null;
  if (m.run('gh', ['auth', 'status']).status !== 0)
    bad('The GitHub CLI is not signed in.', 'Run gh auth login.');
  else {
    const view = m.run('gh', ['repo', 'view', '--json', 'nameWithOwner', '--jq', '.nameWithOwner']);
    repo = view.status === 0 && /^[\w.-]+\/[\w.-]+$/.test(view.stdout) ? view.stdout : null;
    if (repo) ok(`GitHub CLI signed in, releasing to ${repo}.`);
    else bad("The GitHub CLI can't read this repo.", 'Run gh repo view in the repo to see why.');
  }

  if (m.run('aws', ['--version']).status !== 0)
    bad('The AWS CLI is not installed. The upload to R2 runs it.', 'brew install awscli');
  else ok('AWS CLI installed.');

  if (!options.skipBuild) {
    if (m.run('xcode-select', ['-p']).status !== 0)
      bad('The Xcode command line tools are missing. The native addon needs them.', 'xcode-select --install');
    else ok('Xcode command line tools installed.');
  }

  if (m.arch === 'arm64') ok('Apple silicon: the app can be built and opened here.');
  else
    bad(
      `Releases build on an Apple silicon Mac, and this one is ${m.arch}. The build's check opens the app.`,
    );

  if (options.skipBuild)
    for (const arch of BUILD_ARCHES) {
      try {
        findMade(path.join(REPO, MAKE_DIR), options.version, arch);
        ok(`--skip-build: ${arch} DMG and ZIP of ${options.version} found in ${MAKE_DIR}.`);
      } catch (error) {
        bad(`--skip-build: ${(error as Error).message}`, 'Run without --skip-build.');
      }
    }

  const r2 = readR2Credentials(m.env, m.run);
  if (r2.missing.length) bad(`R2 credentials missing: ${r2.missing.join(', ')}.`, r2SetupHelp(r2.missing));
  else
    ok(
      `R2 credentials: ${R2_NAMES.map((n) => `${n} from the ${r2.sources[n] === 'default' ? 'default' : r2.sources[n]}`).join(', ')}.`,
    );

  return { checks, repo, r2 };
}

/** The release checks as rows, in the order `pnpm release` makes them. */
export function releaseChecks(
  state: RepoState & { fetched: boolean },
  version: string,
  changelog: string,
  tag = macTag(version),
): Check[] {
  const problems = releaseProblems({ ...state, version, changelog, tag });
  const rows: Check[] = [];
  if (!state.fetched)
    rows.push({ ok: false, text: "Couldn't fetch origin.", fix: 'Check the network and git remote -v.' });
  rows.push({
    ok: true,
    text: `Version ${version} (${channel(version) === 'test' ? 'test version' : 'stable version'}).`,
  });
  const has = (start: string) => problems.find((p) => p.startsWith(start));
  const row = (problem: string | undefined, text: string) =>
    rows.push(problem ? { ok: false, text: problem } : { ok: true, text });
  row(has('Release from main'), 'On main.');
  row(has('There are uncommitted'), 'Nothing uncommitted.');
  row(has('main differs'), `main is origin/main (${state.head.slice(0, 8)}).`);
  row(has('CHANGELOG.md'), `CHANGELOG.md has notes for ${version}.`);
  row(
    has(`${tag} exists`),
    state.tagCommit
      ? `${tag} is already on this commit: a re-run, nothing is tagged again.`
      : `${tag} is free.`,
  );
  return rows;
}

// ---------------------------------------------------------------------------------------------
// Tested services

/** The services the notes say weren't checked or failed: `Claude: no Anthropic API key …`. */
export function serviceGaps(section: string): string[] {
  const gaps: string[] = [];
  for (const line of section.split('\n')) {
    const cells = line.split('|').map((c) => c.trim());
    if (cells.length < 4) continue;
    const [, service, result] = cells;
    if (!service || !result) continue;
    const m = /^\*\*(Not checked|Failed)\*\*:?\s*(.*)$/.exec(result);
    if (m) gaps.push(`${service}: ${m[1].toLowerCase()}${m[2] ? `, ${m[2]}` : ''}`);
  }
  if (!gaps.length && section.includes('**Not checked**'))
    gaps.push(section.split('\n').at(-1) ?? 'Not checked.');
  return gaps;
}

// ---------------------------------------------------------------------------------------------
// Files, checksums and the GitHub release

export interface LocalAsset {
  name: string;
  path: string;
  size: number;
  sha256: string;
}
export interface RemoteAsset {
  name: string;
  size: number;
  /** `sha256:<hex>`, when GitHub has it. */
  digest?: string | null;
}

export const releaseFiles = (version: string): string[] =>
  BUILD_ARCHES.flatMap((arch) => {
    const n = makeNames(version, arch) as { dmg: string; zip: string };
    return [n.dmg, n.zip];
  }).sort();

/** `SHA256SUMS.txt`, as `sha256sum` writes it: `<hash>  <name>`, one per line, by name. */
export const sha256sums = (files: readonly { name: string; sha256: string }[]): string =>
  `${[...files]
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((f) => `${f.sha256}  ${f.name}`)
    .join('\n')}\n`;

/**
 * What to do with each file for a release that may already have some: upload the missing ones,
 * leave the same ones, and replace a different one only on a draft. A published release's files
 * never change, so a different file there is a conflict. Running it twice uploads nothing.
 */
export function assetPlan(local: readonly LocalAsset[], remote: readonly RemoteAsset[], draft: boolean) {
  const upload: string[] = [];
  const replace: string[] = [];
  const same: string[] = [];
  const conflicts: string[] = [];
  for (const file of local) {
    const there = remote.find((r) => r.name === file.name);
    if (!there) upload.push(file.name);
    else if (
      there.size === file.size &&
      (!there.digest || there.digest.toLowerCase() === `sha256:${file.sha256}`)
    )
      same.push(file.name);
    else if (draft) replace.push(file.name);
    else conflicts.push(file.name);
  }
  return { upload, replace, same, conflicts };
}

/** The release notes: what this build is, the changelog section, then the tested services. */
export function notesText(version: string, changelog: string, tagMessage: string): string {
  const intro = `Unsigned test build of Strukt ${version}. macOS blocks it the first time: open it, then choose Open Anyway in System Settings › Privacy & Security. Checksums are in SHA256SUMS.txt.`;
  return `${intro}\n\n${releaseNotes(changelog, version)}\n\n${servicesSection(tagMessage)}\n`;
}

const sha256Of = (file: string) =>
  new Promise<string>((resolve, reject) => {
    const hash = createHash('sha256');
    createReadStream(file)
      .on('data', (chunk) => hash.update(chunk))
      .on('error', reject)
      .on('end', () => resolve(hash.digest('hex')));
  });

// ---------------------------------------------------------------------------------------------
// The plan

export interface PlanInput {
  version: string;
  tag: string;
  head: string;
  repo: string | null;
  tagCommit: string | null;
  tagOnOrigin: boolean;
  skipBuild: boolean;
  services: string;
}

export function planLines(p: PlanInput): string[] {
  const test = channel(p.version) === 'test';
  const out = path.join('apps/desktop/out/release', p.version);
  const lines: string[] = [];
  let n = 0;
  const step = (text: string, ...more: string[]) => {
    lines.push(`  ${++n}. ${text}`);
    for (const m of more) lines.push(`     ${m}`);
  };
  step(`Tested services: ${p.services}`);
  if (p.skipBuild) step(`Reuse the arm64 build in ${MAKE_DIR} (--skip-build).`);
  else
    step(
      'pnpm install --frozen-lockfile, then build the Apple silicon app:',
      'node-gyp rebuild --arch=<arch> in packages/native-darwin',
      `pnpm --filter @strukt/desktop make --arch=<arch>`,
      `with apps/desktop's version set to ${p.version} (put back after), VERSION=${p.version},`,
      `STRUKT_BUILD_ID=${p.head || '<HEAD>'}, STRUKT_UPDATE_REPO=${p.repo ?? '<owner/name>'}`,
    );
  step(
    'Check the build: node tooling/scripts/check-make.mjs for arm64',
    'version, commit, bundle id, every binary for its Mac type, signature (ad hoc),',
    'the app opens and its engine answers, and the ZIP',
  );
  step(`Copy the files to ${out} and write SHA256SUMS.txt:`, ...releaseFiles(p.version));
  if (!p.tagCommit) step(`Tag ${p.tag} on ${p.head.slice(0, 8)} with the services' results, and push it.`);
  else if (p.tagCommit !== p.head)
    step(
      `${p.tag} is on ${p.tagCommit.slice(0, 8)}, not this commit: the checks stop the release before this.`,
    );
  else if (!p.tagOnOrigin) step(`${p.tag} is already on this commit. Push it to origin.`);
  else step(`${p.tag} is already on this commit and on origin. Nothing to tag.`);
  step(
    `GitHub release ${p.tag} on ${p.repo ?? '<owner/name>'}: make a draft (or reuse it), attach the files it is missing,`,
    test
      ? 'then publish it as a prerelease (not marked latest).'
      : 'and leave it as a draft for you to publish.',
  );
  step(
    test
      ? `Upload to R2 (bucket strukt) for the alpha channel: infra/downloads/scripts/upload.ts.`
      : 'Upload to R2 for stable and alpha once you publish the draft: run again with --skip-build.',
  );
  step(`Print the release link and what ${DOWNLOADS} serves for each channel.`);
  return lines;
}

const printChecks = (title: string, checks: readonly Check[], redactor: Redactor) => {
  process.stdout.write(`\n${title}\n`);
  for (const c of checks) {
    process.stdout.write(`  ${c.ok ? 'ok  ' : 'FAIL'} ${redactor.values(c.text)}\n`);
    if (!c.ok && c.fix) process.stdout.write(`${c.fix.replace(/^/gm, '       ')}\n`);
  }
};

// ---------------------------------------------------------------------------------------------
// What downloads.strukt.app serves

export async function servedSummary(fetcher: typeof fetch = fetch): Promise<string[]> {
  const lines: string[] = [];
  try {
    const latest = await fetcher(`${DOWNLOADS}/latest.json`, { redirect: 'manual' });
    if (latest.status >= 300 && latest.status < 400)
      lines.push('/latest.json: behind Cloudflare Access (sign in at the address to see it).');
    else if (latest.ok) lines.push(`/latest.json: ${JSON.stringify(await latest.json())}`);
    else lines.push(`/latest.json: HTTP ${latest.status}.`);
  } catch (error) {
    lines.push(`/latest.json: couldn't read it (${(error as Error).message}).`);
  }
  // Both feeds: Intel Macs still get the last release built for them (ADR 0060).
  for (const ch of ['alpha', 'stable'])
    for (const arch of ['x64', 'arm64']) {
      const url = `${DOWNLOADS}/updates/${ch}/darwin-${arch}/releases.json`;
      try {
        const res = await fetcher(url);
        const body = (await res.json()) as { currentRelease?: string };
        lines.push(`${ch} feed, ${arch}: ${body.currentRelease || 'empty'}`);
      } catch (error) {
        lines.push(`${ch} feed, ${arch}: couldn't read it (${(error as Error).message}).`);
      }
    }
  return lines;
}

// ---------------------------------------------------------------------------------------------
// The release

class Stop extends Error {}

async function main(argv: string[]): Promise<number> {
  const options = parseOptions(argv);
  const { version } = options;
  const test = channel(version) === 'test';
  const redactor = new Redactor();
  const say = (text = '') => process.stdout.write(`${redactor.values(text)}\n`);
  const run: Run = (cmd, args, o) => runSync(cmd, args, o);
  // Mac releases tag mac-v<version> (ADR 0072). A version tagged v<version> before keeps it. Those
  // were all pre-releases: a plain x.y.z v-tag is a plugin release, never a Mac one.
  const legacy = version.includes('-') && run('git', ['tag', '--list', `v${version}`]).stdout.trim() !== '';
  const tag = macTag(version, legacy);

  say(
    `Release ${version} from this Mac${options.dryRun ? ' (dry run: nothing is built, tagged, published or uploaded)' : ''}.`,
  );

  // 1. Checks
  const changelog = readFileSync(path.join(REPO, 'CHANGELOG.md'), 'utf8');
  const state = readRepo(run, tag);
  const repoChecks = releaseChecks(state, version, changelog, tag);
  const machine = machineChecks(
    { platform: process.platform, arch: process.arch, env: process.env, run },
    options,
  );
  for (const v of Object.values(machine.r2.values)) redactor.add(v);
  printChecks('Release checks', repoChecks, redactor);
  printChecks('This Mac', machine.checks, redactor);
  const failed = [...repoChecks, ...machine.checks].filter((c) => !c.ok).length;

  // The tested services: from the tag's message when it is already here, else run now.
  const tagMessage = state.tagCommit
    ? run('git', ['for-each-ref', `refs/tags/${tag}`, '--format=%(contents)']).stdout
    : '';
  const servicesPlan = state.tagCommit
    ? `from ${tag}'s message (checked when it was tagged), not run again.`
    : options.skipServices
      ? 'skipped (--skip-services), the notes say Not checked.'
      : options.dryRun || options.readOnly
        ? 'pnpm release:services --read-only (changes nothing, spends no tokens).'
        : 'pnpm release:services, every step.';

  say('\nPlan');
  for (const line of planLines({
    version,
    tag,
    head: state.head,
    repo: machine.repo,
    tagCommit: state.tagCommit,
    tagOnOrigin: state.tagOnOrigin,
    skipBuild: options.skipBuild,
    services: servicesPlan,
  }))
    say(line);

  if (failed) {
    say(
      `\n${failed} check${failed === 1 ? '' : 's'} failed. ${options.dryRun ? 'A real run would stop here.' : 'Nothing was done.'}`,
    );
    if (!options.dryRun) return 1;
  }

  let services: string;
  const scratch = mkdtempSync(path.join(tmpdir(), 'strukt-release-local-'));
  try {
    if (state.tagCommit) services = servicesSection(tagMessage);
    else if (options.skipServices)
      services = notCheckedSection('skipped with pnpm release:local --skip-services.');
    else {
      if (
        !options.dryRun &&
        !options.yes &&
        !(await confirm(`\nRun the service checks, build, tag, publish and upload ${tag}?`))
      )
        throw new Stop('Nothing was done.');
      services = runServiceChecks({ run, redactor, readOnly: options.readOnly || options.dryRun, scratch });
    }
    const gaps = serviceGaps(services);
    say(`\nTested services${gaps.length ? `, not all checked:` : ': every one passed.'}`);
    for (const g of gaps) say(`  ${redactor.clean(g)}`);

    if (options.dryRun) {
      say(
        `\nDry run done. ${failed ? 'Fix the failed checks first.' : `Run pnpm release:local ${version} to release it.`}`,
      );
      return failed ? 1 : 0;
    }
    if (state.tagCommit && !options.yes && !(await confirm(`\nBuild, publish and upload ${tag}?`)))
      throw new Stop('Nothing was done.');

    // 3. Build
    if (!options.skipBuild) await buildApp({ version, head: state.head, repo: machine.repo!, run, redactor });

    // 4. Check each build
    for (const arch of BUILD_ARCHES) {
      say(`\nChecking the ${arch} build`);
      const code = await stream(
        process.execPath,
        [
          'tooling/scripts/check-make.mjs',
          MAKE_DIR,
          '--arch',
          arch,
          '--version',
          version,
          '--build',
          state.head,
          '--signed',
          'no',
          '--notarized',
          'no',
        ],
        redactor,
      );
      if (code !== 0) throw new Stop(`The ${arch} build failed its checks. Nothing was tagged or published.`);
    }

    // 5. Files and checksums
    const outDir = path.join(REPO, 'apps/desktop/out/release', version);
    rmSync(outDir, { recursive: true, force: true });
    mkdirSync(outDir, { recursive: true });
    const assets: LocalAsset[] = [];
    for (const arch of BUILD_ARCHES) {
      const made = findMade(path.join(REPO, MAKE_DIR), version, arch) as { dmg: string; zip: string };
      for (const file of [made.dmg, made.zip]) {
        const to = path.join(outDir, path.basename(file));
        copyFileSync(file, to);
        assets.push({
          name: path.basename(to),
          path: to,
          size: statSync(to).size,
          sha256: await sha256Of(to),
        });
      }
    }
    const sums = sha256sums(assets);
    const sumsFile = path.join(outDir, 'SHA256SUMS.txt');
    writeFileSync(sumsFile, sums);
    assets.push({
      name: 'SHA256SUMS.txt',
      path: sumsFile,
      size: Buffer.byteLength(sums),
      sha256: createHash('sha256').update(sums).digest('hex'),
    });
    say(`\nSHA256SUMS.txt in ${path.relative(REPO, outDir)}:\n${sums.trimEnd()}`);

    // 6. Tag
    const now = readRepo(run, tag);
    if (now.head !== state.head || now.dirty)
      throw new Stop(
        'The checkout changed while building. Commit nothing during a release, then run it again.',
      );
    let message = tagMessage;
    if (!state.tagCommit) {
      message = `Strukt ${version}\n\n${services}\n`;
      const file = path.join(scratch, 'tag.txt');
      writeFileSync(file, message);
      must(
        run('git', ['tag', '-a', tag, '--cleanup=verbatim', '-F', file]),
        `Couldn't tag ${tag}.`,
        redactor,
      );
      say(`\nTagged ${tag} on ${state.head.slice(0, 8)}.`);
    }
    if (!state.tagOnOrigin) {
      must(run('git', ['push', 'origin', `refs/tags/${tag}`]), `Couldn't push ${tag}.`, redactor);
      say(`Pushed ${tag}. No build starts on GitHub (ADR 0037).`);
    }

    // 7. GitHub release
    const notesFile = path.join(scratch, 'notes.md');
    writeFileSync(notesFile, notesText(version, changelog, message));
    const release = githubRelease({ tag, version, test, assets, notesFile, run, redactor, say });

    // 8. R2
    if (release.isDraft) {
      say(
        `\n${tag} waits as a draft: check a DMG, publish it in GitHub › Releases, then run pnpm release:local ${version} --skip-build to send it to the downloads site.`,
      );
    } else {
      const info = JSON.parse(
        must(
          run('gh', ['release', 'view', tag, '--json', 'body,publishedAt']),
          `Couldn't read ${tag}.`,
          redactor,
        ),
      ) as { body: string; publishedAt: string };
      const bodyFile = path.join(scratch, 'body.md');
      writeFileSync(bodyFile, info.body);
      say(`\nUploading ${version} to R2 (${test ? 'alpha' : 'stable and alpha'})`);
      const env = { ...process.env, ...machine.r2.values };
      const code = await stream(
        'pnpm',
        [
          'exec',
          'tsx',
          'infra/downloads/scripts/upload.ts',
          '--version',
          version,
          '--channel',
          release.isPrerelease ? 'alpha' : 'stable',
          '--dir',
          outDir,
          '--notes-file',
          bodyFile,
          '--date',
          info.publishedAt,
        ],
        redactor,
        { env },
      );
      if (code !== 0)
        throw new Stop(
          `The upload to R2 failed. The GitHub release is done: run pnpm release:local ${version} --skip-build to try the upload again.`,
        );
    }

    // 9. Summary
    say(`\nDone. ${release.url}`);
    say(`What ${DOWNLOADS} serves now:`);
    for (const line of await servedSummary()) say(`  ${line}`);
    return 0;
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

function must(r: Result, message: string, redactor: Redactor): string {
  if (r.status !== 0) throw new Stop(`${message}\n${redactor.clean(r.stderr || r.stdout)}`);
  return r.stdout;
}

async function confirm(question: string): Promise<boolean> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await rl.question(`${question} [y/N] `);
  rl.close();
  return /^y(es)?$/i.test(answer.trim());
}

function runServiceChecks(o: { run: Run; redactor: Redactor; readOnly: boolean; scratch: string }): string {
  const env = { ...process.env };
  if (!env.GITHUB_TOKEN?.trim() && !env.GH_TOKEN?.trim()) {
    const token = o.run('gh', ['auth', 'token']);
    if (token.status === 0 && token.stdout) env.GITHUB_TOKEN = token.stdout;
  }
  o.redactor.add(env.GITHUB_TOKEN);
  o.redactor.add(env.GH_TOKEN);
  for (const name of R2_NAMES) delete env[name];
  const notesFile = path.join(o.scratch, 'services.md');
  process.stdout.write(`\nTested services${o.readOnly ? ' (read only)' : ''}\n`);
  const checks = spawnSync(
    'pnpm',
    ['--silent', 'release:services', '--notes', notesFile, ...(o.readOnly ? ['--read-only'] : [])],
    {
      cwd: REPO,
      env,
      stdio: ['ignore', 'inherit', 'inherit'],
    },
  );
  return existsSync(notesFile)
    ? readFileSync(notesFile, 'utf8').trim()
    : notCheckedSection(
        `the checks didn't run (exit ${checks.status ?? checks.signal ?? checks.error?.message}).`,
      );
}

async function buildApp(o: { version: string; head: string; repo: string; run: Run; redactor: Redactor }) {
  const pkgFile = path.join(REPO, 'apps/desktop/package.json');
  const original = readFileSync(pkgFile, 'utf8');
  const restore = () => writeFileSync(pkgFile, original);
  const onSignal = () => {
    restore();
    process.stderr.write(
      '\nStopped. apps/desktop/package.json is put back. Run pnpm install to rebuild the native addon for this Mac.\n',
    );
    process.exit(130);
  };
  process.once('SIGINT', onSignal);
  const env = buildEnv(process.env, { version: o.version, commit: o.head, repo: o.repo });
  let addonMoved = false;
  try {
    const step = async (title: string, cmd: string, args: string[], cwd?: string) => {
      process.stdout.write(`\n${title}\n`);
      if ((await stream(cmd, args, o.redactor, { env, cwd })) !== 0) throw new Stop(`${title} failed.`);
    };
    await step('pnpm install --frozen-lockfile', 'pnpm', ['install', '--frozen-lockfile']);
    const pkg = JSON.parse(original) as { version: string };
    writeFileSync(pkgFile, `${JSON.stringify({ ...pkg, version: o.version }, null, 2)}\n`);
    for (const arch of BUILD_ARCHES) {
      const names = makeNames(o.version, arch) as { dmg: string; zip: string };
      // A failed build must not leave an older file of the same name to check.
      for (const name of [names.dmg, names.zip])
        for (const old of findAllMade(name)) rmSync(old, { force: true });
      addonMoved = arch !== process.arch;
      await step(
        `Native addon for ${arch}`,
        'pnpm',
        ['exec', 'node-gyp', 'rebuild', `--arch=${arch}`],
        path.join(REPO, 'packages/native-darwin'),
      );
      await step(`Build ${arch}`, 'pnpm', ['--filter', '@strukt/desktop', 'make', `--arch=${arch}`]);
    }
    addonMoved = false;
  } finally {
    restore();
    process.removeListener('SIGINT', onSignal);
    if (addonMoved) {
      process.stdout.write('\nRebuilding the native addon for this Mac\n');
      await stream('pnpm', ['exec', 'node-gyp', 'rebuild'], o.redactor, {
        cwd: path.join(REPO, 'packages/native-darwin'),
      });
    }
  }
}

function findAllMade(name: string): string[] {
  const found: string[] = [];
  for (const arch of BUILD_ARCHES) {
    for (const dir of [`dmg/${arch}`, `zip/darwin/${arch}`]) {
      const file = path.join(REPO, MAKE_DIR, dir, name);
      if (existsSync(file)) found.push(file);
    }
  }
  return found;
}

/** The environment `make` gets: the release workflow's, and nothing that changes what ships. */
export function buildEnv(
  env: NodeJS.ProcessEnv,
  o: { version: string; commit: string; repo: string },
): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {
    ...env,
    VERSION: o.version,
    STRUKT_BUILD_ID: o.commit,
    STRUKT_UPDATE_REPO: o.repo,
  };
  for (const name of [
    ...R2_NAMES,
    'STRUKT_UPDATE_TEST_URL',
    'STRUKT_UPDATE_URL',
    'STRUKT_E2E',
    'STRUKT_ENGINE_HELPER',
    'STRUKT_SKIP_EDITOR_FETCH',
    'STRUKT_SIGNED',
    'STRUKT_TARGET_ARCH',
    'APPLE_SIGNING_IDENTITY',
  ])
    delete out[name];
  return out;
}

interface ReleaseInfo {
  isDraft: boolean;
  isPrerelease: boolean;
  url: string;
  assets: RemoteAsset[];
}

function githubRelease(o: {
  tag: string;
  version: string;
  test: boolean;
  assets: LocalAsset[];
  notesFile: string;
  run: Run;
  redactor: Redactor;
  say: (text: string) => void;
}): ReleaseInfo {
  const view = (): ReleaseInfo | null => {
    const r = o.run('gh', ['release', 'view', o.tag, '--json', 'isDraft,isPrerelease,url,assets']);
    if (r.status !== 0) {
      if (/not found/i.test(r.stderr)) return null;
      throw new Stop(`Couldn't read the GitHub release ${o.tag}.\n${o.redactor.clean(r.stderr)}`);
    }
    return JSON.parse(r.stdout) as ReleaseInfo;
  };
  let release = view();
  if (!release) {
    must(
      o.run('gh', [
        'release',
        'create',
        o.tag,
        '--draft',
        '--verify-tag',
        '--title',
        `Strukt ${o.version}`,
        '--notes-file',
        o.notesFile,
        ...(o.test ? ['--prerelease'] : []),
      ]),
      `Couldn't make the GitHub release ${o.tag}.`,
      o.redactor,
    );
    o.say(`\nMade the draft release ${o.tag}.`);
    release = view();
    if (!release) throw new Stop(`The GitHub release ${o.tag} isn't there after making it.`);
  } else o.say(`\nThe GitHub release ${o.tag} exists (${release.isDraft ? 'draft' : 'published'}).`);

  const plan = assetPlan(o.assets, release.assets, release.isDraft);
  if (plan.conflicts.length)
    throw new Stop(
      `${o.tag} is published and its ${plan.conflicts.join(', ')} differ from this build. A published release never changes: release a new version.`,
    );
  const pathOf = (name: string) => o.assets.find((a) => a.name === name)!.path;
  if (plan.upload.length) {
    must(
      o.run('gh', ['release', 'upload', o.tag, ...plan.upload.map(pathOf)]),
      `Couldn't attach the files to ${o.tag}.`,
      o.redactor,
    );
    o.say(`Attached ${plan.upload.join(', ')}.`);
  }
  if (plan.replace.length) {
    must(
      o.run('gh', ['release', 'upload', o.tag, '--clobber', ...plan.replace.map(pathOf)]),
      `Couldn't replace the files on ${o.tag}.`,
      o.redactor,
    );
    o.say(`Replaced ${plan.replace.join(', ')} on the draft.`);
  }
  if (plan.same.length) o.say(`Already attached: ${plan.same.join(', ')}.`);
  if (release.isDraft) {
    must(
      o.run('gh', ['release', 'edit', o.tag, '--notes-file', o.notesFile]),
      `Couldn't set ${o.tag}'s notes.`,
      o.redactor,
    );
    if (o.test) {
      must(
        o.run('gh', ['release', 'edit', o.tag, '--draft=false', '--prerelease', '--latest=false']),
        `Couldn't publish ${o.tag}.`,
        o.redactor,
      );
      o.say(`Published ${o.tag} as a prerelease.`);
    }
  }
  const final = view();
  if (!final) throw new Stop(`The GitHub release ${o.tag} is gone.`);
  return final;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (error: unknown) => {
      process.stderr.write(`\n${error instanceof Error ? error.message : String(error)}\n`);
      process.exit(1);
    },
  );
}
