#!/usr/bin/env node
/**
 * `pnpm release 0.9.1-alpha.1`: checks that a release can go out, tags `main` and pushes the tag.
 * The release workflow then builds both Macs, checks what it built and makes the release
 * (docs/releasing.md). The Start a release workflow runs this same script from GitHub's Actions
 * tab.
 *
 * Checks: a version like 0.9.1 or 0.9.1-alpha.1, on main, nothing uncommitted, main the same as
 * origin/main, a `## <version>` (or `## <x.y.z>`) section in CHANGELOG.md, and no tag of that name
 * on another commit. A tag already on this commit means an earlier run got that far: nothing is
 * tagged again and the script succeeds, so a re-run is safe.
 *
 * Then it runs the tested services' checks (`pnpm release:services`) and puts their results in the
 * tag's message, where the release workflow finds them for the notes. Where there are no
 * credentials (Start a release on GitHub), the checks are skipped and the notes say Not checked.
 * A failed or skipped check never stops the release, and is always shown and written down.
 * Asks before pushing unless `--yes` is given.
 *
 *   --yes             don't ask
 *   --read-only       run only the check steps that write nothing and spend no tokens
 *   --skip-services   don't run the checks, and say so in the notes
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { channel, macTag, notCheckedSection, parseVersion, releaseProblems } from './release-notes.mjs';

const args = process.argv.slice(2);
const yes = args.includes('--yes');
const readOnly = args.includes('--read-only');
const skipServices = args.includes('--skip-services');
const given = args.find((a) => !a.startsWith('--'));
const git = (...a) => execFileSync('git', a, { encoding: 'utf8' }).trim();
const fail = (message) => {
  process.stderr.write(`${message}\n`);
  process.exit(1);
};

/** Where the checks find credentials: these variables, or the Keychain on a Mac. */
const CREDENTIAL_VARS = ['ANTHROPIC_API_KEY', 'GITHUB_TOKEN', 'GH_TOKEN', 'LINEAR_API_KEY'];

/**
 * Off for now (ADR 0037): a pushed tag starts no build on GitHub, so tagging here would release
 * nothing. `pnpm release:local` makes the same checks, builds, tags and publishes from this Mac.
 * Set this back to true with the workflows' triggers to release through GitHub again.
 */
const GITHUB_BUILDS = false;

if (!given) fail('Give a version: pnpm release 0.9.1-alpha.1');
const version = parseVersion(given);
if (!version) fail(`${given} is not a version like 0.9.1 or 0.9.1-alpha.1.`);
if (!GITHUB_BUILDS)
  fail(
    `Release builds on GitHub are off (ADR 0037), so a tag alone releases nothing. Run pnpm release:local ${version}: it checks, builds, tags and publishes from this Mac.`,
  );
const tag = macTag(version);

git('fetch', '--quiet', '--tags', 'origin');
const head = git('rev-parse', 'HEAD');
const tagCommit = git('tag', '--list', tag) ? git('rev-list', '-n', '1', tag) : null;
const [problem] = releaseProblems({
  version,
  branch: git('rev-parse', '--abbrev-ref', 'HEAD'),
  dirty: Boolean(git('status', '--porcelain')),
  head,
  originMain: git('rev-parse', 'origin/main'),
  changelog: readFileSync(new URL('../../CHANGELOG.md', import.meta.url), 'utf8'),
  tagCommit,
});
if (problem) fail(problem);

if (tagCommit) {
  process.stdout.write(`${tag} is already on main's latest commit. Nothing to tag.\n`);
  process.exit(0);
}

// The tested services' checks. Their section goes into the tag's message.
const scratch = mkdtempSync(join(tmpdir(), 'strukt-release-'));
const cleanUp = () => rmSync(scratch, { recursive: true, force: true });
const hasCredentials = process.platform === 'darwin' || CREDENTIAL_VARS.some((v) => process.env[v]?.trim());
let services;
if (skipServices) {
  services = notCheckedSection('skipped with pnpm release --skip-services.');
  process.stdout.write('Tested services: not checked (--skip-services).\n');
} else if (!hasCredentials) {
  services = notCheckedSection('no credentials where the release started.');
  process.stdout.write('Tested services: not checked. No credentials here.\n');
} else {
  const notesFile = join(scratch, 'services.md');
  const checks = spawnSync(
    'pnpm',
    ['--silent', 'release:services', '--notes', notesFile, ...(readOnly ? ['--read-only'] : [])],
    { stdio: ['ignore', 'inherit', 'inherit'] },
  );
  services = existsSync(notesFile)
    ? readFileSync(notesFile, 'utf8').trim()
    : notCheckedSection(
        `the checks didn't run (exit ${checks.status ?? checks.signal ?? checks.error?.message}).`,
      );
  const verdict =
    {
      0: 'Every tested service passed.',
      2: 'A tested service failed. The release notes will mark it.',
      3: 'Some tested services were not checked, or not fully. The release notes will say so.',
    }[checks.status] ?? "The service checks didn't run. The release notes will say so.";
  process.stdout.write(`${verdict}\n`);
}

const then =
  channel(version) === 'test'
    ? 'The release workflow builds and checks it, then publishes it as a prerelease.'
    : 'The release workflow builds and checks it, then leaves a draft for you to publish.';
process.stdout.write(`Tag ${tag} on ${git('log', '-1', '--format=%h %s')} and push it to origin. ${then}\n`);
if (!yes) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await rl.question('Go ahead? [y/N] ');
  rl.close();
  if (!/^y(es)?$/i.test(answer.trim())) {
    cleanUp();
    fail('Nothing was tagged.');
  }
}
// Verbatim, so git keeps the notes' `###` heading instead of dropping it as a comment.
const message = join(scratch, 'tag.txt');
writeFileSync(message, `Strukt ${version}\n\n${services}\n`);
git('tag', '-a', tag, '--cleanup=verbatim', '-F', message);
cleanUp();
git('push', 'origin', tag);
process.stdout.write(`Pushed ${tag}. Follow the build in GitHub › Actions › Release.\n`);
