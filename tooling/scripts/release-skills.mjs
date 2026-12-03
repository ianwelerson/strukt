#!/usr/bin/env node
/**
 * Releases a Strukt skill from this Mac (ADR 0072, ADR 0077). Each skill has its own version and
 * changelog. Claude Code and `npx skills` install a skill from a repo's files at a branch, and
 * never build it, so a release commits the built skill to the `release/skills` branch and tags
 * that commit. A claude.ai upload takes a zip, attached to the GitHub release. `main` never holds
 * built files.
 *
 *   pnpm release:skills dashboards 0.1.0 --dry-run   every check, then the plan; nothing is changed
 *   pnpm release:skills dashboards 0.1.0             checks, builds, commits to release/skills, tags, asks before pushing
 *   pnpm release:skills dashboards 0.1.0 --push      the same, and pushes without asking
 *   pnpm release:skills --check-only                 builds every skill and runs the release check
 *
 * The release check: no source maps, nothing minified, a LICENSE, third-party notices, a changelog
 * section for the version, and a SKILL.md a claude.ai upload accepts, carrying the version.
 *
 * Each release is tagged `skills-<skill>-v<version>` and gets a GitHub release with its changelog
 * section and the zip, a pre-release while the version is below 1.0.0 or has a suffix.
 */
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { isPrerelease, section } from './release-notes.mjs';
import {
  BRANCH,
  MARKETPLACE,
  PLUGIN,
  SKILLS,
  branchReadme,
  marketplaceJson,
  releaseCheck,
  skillsReleaseTitle,
  skillsTag,
  zipSkill,
} from './skills-release.mjs';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const args = process.argv.slice(2);
const flags = new Set(args.filter((a) => a.startsWith('--')));
const [skillArg, versionArg] = args.filter((a) => !a.startsWith('--'));

const say = (t = '') => process.stdout.write(`${t}\n`);
function stop(message) {
  console.error(`\n${message}`);
  process.exit(1);
}
const run = (cmd, a, o = {}) => spawnSync(cmd, a, { cwd: ROOT, encoding: 'utf8', ...o });
const git = (...a) => {
  const r = run('git', a);
  if (r.status !== 0) stop(`git ${a.join(' ')} failed:\n${r.stderr}`);
  return r.stdout.trim();
};
const skillDir = (skill) => join(ROOT, 'skills', skill);
const builtDir = (skill) => join(skillDir(skill), 'dist', skill);
const changelogOf = (skill) =>
  existsSync(join(skillDir(skill), 'CHANGELOG.md'))
    ? readFileSync(join(skillDir(skill), 'CHANGELOG.md'), 'utf8')
    : '';

function build(skill) {
  const r = run('node', ['build.mjs'], { cwd: skillDir(skill) });
  if (r.status !== 0) stop(`Building ${skill} failed:\n${r.stdout}${r.stderr}`);
}

if (flags.has('--check-only')) {
  let failed = 0;
  for (const s of SKILLS) {
    build(s);
    const { problems, files, bytes } = releaseCheck(builtDir(s));
    say(
      `${s}: ${files} files, ${(bytes / 1048576).toFixed(1)} MiB. ${problems.length ? 'Not ready:' : 'Ready.'}`,
    );
    for (const x of problems) say(`  - ${x}`);
    failed += problems.length ? 1 : 0;
  }
  process.exit(failed ? 1 : 0);
}

if (!SKILLS.includes(skillArg ?? '') || !/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(versionArg ?? ''))
  stop(`Give a skill and a version: pnpm release:skills <${SKILLS.join('|')}> 0.1.0 [--dry-run]`);
const skill = skillArg;
const version = versionArg;
const pkg = JSON.parse(readFileSync(join(skillDir(skill), 'package.json'), 'utf8'));
const dry = flags.has('--dry-run');
const name = `strukt-${skill}`;

say(`Release ${name} ${version}${dry ? ' (dry run: nothing is committed, tagged or pushed)' : ''}.`);

// 1. The repo: main, clean, the same as origin/main.
run('git', ['fetch', '--quiet', '--tags', 'origin']);
const problems = [];
if (git('rev-parse', '--abbrev-ref', 'HEAD') !== 'main')
  problems.push('Release from main. Switch to main first.');
if (git('status', '--porcelain')) problems.push('There are uncommitted changes. Commit or stash them first.');
const head = git('rev-parse', 'HEAD');
if (run('git', ['rev-parse', 'origin/main']).stdout.trim() !== head)
  problems.push('main differs from origin/main. Push or pull first.');
if (pkg.version !== version)
  problems.push(`skills/${skill}/package.json says ${pkg.version}, not ${version}. Bump it on main first.`);

// 2. The skill: its tests, a build and the release check.
say('Checking the skill (its tests and the shared engine’s)…');
const t = run('pnpm', ['--filter', '@strukt/skills-shared', '--filter', `@strukt/skills-${skill}`, 'test']);
if (t.status !== 0)
  problems.push(`The skill’s tests failed:\n${t.stdout.trim().split('\n').slice(-15).join('\n')}`);
build(skill);
const check = releaseCheck(builtDir(skill), { version, changelog: changelogOf(skill) });
problems.push(...check.problems);

// 3. The tag.
const tag = skillsTag(skill, version);
if (
  git('tag', '--list', tag) ||
  run('git', ['ls-remote', '--exit-code', '--tags', 'origin', tag]).status === 0
)
  problems.push(`${tag} exists already. A new release needs a new version.`);
const hasBranch = run('git', ['rev-parse', '--verify', '--quiet', `origin/${BRANCH}`]).status === 0;
const prerelease = isPrerelease(version);

say();
for (const x of problems) say(`✗ ${x}`);
if (!problems.length)
  say(`✓ ${name} ${version}: ${check.files} files, ${(check.bytes / 1048576).toFixed(1)} MiB, ready.`);
say();
say('The plan:');
say(
  `  1. Copy skills/${skill}/dist/${skill} to skills/${skill} on ${BRANCH}${hasBranch ? '' : ' (a new branch, with no history of main)'}.`,
);
say(
  `  2. Write .claude-plugin/marketplace.json (the ${MARKETPLACE} marketplace, plugin ${PLUGIN}) and the README there.`,
);
say(`  3. Commit "release: ${name} ${version}" from main ${head.slice(0, 8)}, and tag it ${tag}.`);
say(`  4. Zip it as ${name}-${version}.zip for claude.ai.`);
say(
  `  5. Push ${BRANCH} and the tag after you confirm, and make the GitHub ${prerelease ? 'pre-release' : 'release'} with the zip.`,
);
if (problems.length) stop('Fix those first.');
if (dry) process.exit(0);

// 4. release/skills: a worktree of its own, so main's checkout is never touched.
const wt = mkdtempSync(join(tmpdir(), 'strukt-release-skills-'));
rmSync(wt, { recursive: true, force: true });
process.once('exit', () => {
  if (existsSync(wt)) run('git', ['worktree', 'remove', '--force', wt]);
});
if (hasBranch) git('worktree', 'add', '-B', BRANCH, wt, `origin/${BRANCH}`);
else {
  git('worktree', 'add', '--detach', wt);
  run('git', ['checkout', '--orphan', BRANCH], { cwd: wt });
  run('git', ['rm', '-rf', '--quiet', '.'], { cwd: wt });
}
const repo = run('gh', ['repo', 'view', '--json', 'nameWithOwner', '-q', '.nameWithOwner']).stdout.trim();
const target = join(wt, 'skills', skill);
rmSync(target, { recursive: true, force: true });
cpSync(builtDir(skill), target, { recursive: true });
writeFileSync(join(wt, 'README.md'), branchReadme(repo));
cpSync(join(ROOT, 'LICENSE'), join(wt, 'LICENSE'));
const mp = marketplaceJson({
  repo,
  version,
  description: 'Strukt’s skills for Claude: live dashboards from your repo’s .strukt/dashboards specs.',
});
const mpDir = join(wt, '.claude-plugin');
rmSync(mpDir, { recursive: true, force: true });
mkdirSync(mpDir, { recursive: true });
writeFileSync(join(mpDir, 'marketplace.json'), `${JSON.stringify(mp, null, 2)}\n`);
// Claude Code checks the marketplace and the skill the way it installs them, when it's on this Mac.
const validate = run('claude', ['plugin', 'validate', wt]);
if (validate.error?.code !== 'ENOENT' && validate.status !== 0)
  stop(`claude plugin validate refused the branch:\n${validate.stdout}${validate.stderr}`);
run('git', ['add', '-A'], { cwd: wt });
const c = run('git', ['commit', '--quiet', '-m', `release: ${name} ${version}\n\nBuilt from main ${head}.`], {
  cwd: wt,
});
if (c.status !== 0) stop(`Couldn't commit on ${BRANCH}:\n${c.stdout}${c.stderr}`);
git('-C', wt, 'tag', '-a', tag, '-m', `${name} ${version}`);
const zip = zipSkill(builtDir(skill), name, join(tmpdir(), `${name}-${version}.zip`));
say(`Committed and tagged ${tag} on ${BRANCH}. The claude.ai zip is ${zip}.`);

/** --push pushes without asking. With no one to ask (no terminal), nothing is pushed. */
async function confirmPush() {
  if (flags.has('--push')) return true;
  if (!process.stdin.isTTY) return false;
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await rl.question(`\nPush ${BRANCH} and ${tag} to origin? (y/N) `);
  rl.close();
  return answer.trim().toLowerCase() === 'y';
}
if (await confirmPush()) {
  git('-C', wt, 'push', 'origin', BRANCH);
  git('-C', wt, 'push', 'origin', `refs/tags/${tag}`);
  const notesFile = join(tmpdir(), `${tag}-notes.md`);
  writeFileSync(notesFile, `${section(changelogOf(skill), version) ?? ''}\n\n${branchReadme(repo)}`);
  // --latest=false: GitHub's Latest release stays the Mac app's.
  const r = run('gh', [
    'release',
    'create',
    tag,
    zip,
    '--verify-tag',
    '--latest=false',
    '--title',
    skillsReleaseTitle('Strukt Dashboards', version),
    '--notes-file',
    notesFile,
    ...(prerelease ? ['--prerelease'] : []),
  ]);
  rmSync(notesFile, { force: true });
  say(
    r.status === 0
      ? `Pushed, with the GitHub ${prerelease ? 'pre-release' : 'release'} ${tag}.`
      : `Pushed, but the GitHub release failed:\n${r.stdout}${r.stderr}`,
  );
} else say(`Not pushed. ${BRANCH} and ${tag} are local. Push them with git push origin ${BRANCH} ${tag}.`);
git('worktree', 'remove', '--force', wt);
