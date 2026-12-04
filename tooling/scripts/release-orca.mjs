#!/usr/bin/env node
/**
 * Releases Strukt for Orca plugins from this Mac (ADR 0072). Each plugin has its own version and
 * changelog. Orca installs a plugin from a repo's files at a tag and never builds it, so a release
 * commits the built plugin to the `release/orca` branch and tags that commit. `main` never holds
 * built files.
 *
 *   pnpm release:orca strukt 0.1.1 --dry-run     every check, then the plan; nothing is changed
 *   pnpm release:orca strukt 0.1.1               checks, builds, commits to release/orca, tags, asks before pushing
 *   pnpm release:orca strukt 0.1.1 --push        the same, and pushes without asking
 *   pnpm release:orca --check-only               builds every plugin as a release and runs the release check
 *
 * The release check: no source maps, nothing minified, a LICENSE, third-party notices, a changelog
 * section for the version, the manifest valid (`orca plugin validate`), and Orca's install limits.
 *
 * Each plugin release is tagged `orca-<plugin>-v<version>` (strukt, dashboards or editor) and gets a
 * GitHub release with its changelog section, a pre-release while the version is below 1.0.0 or has
 * a suffix. The catalog commit also gets the next bare `vX.Y.Z` tag, which is what Orca's plugin
 * directory lists.
 */
import { spawnSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import {
  isPrerelease,
  nextDirectoryTag,
  orcaPluginKey,
  orcaReleaseNotes,
  orcaReleaseTitle,
  orcaTag,
  withCatalogRelease,
} from './release-notes.mjs';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const ORCA = process.env.ORCA ?? '/Applications/Orca.app/Contents/Resources/bin/orca';
const PLUGINS = ['strukt', 'dashboards', 'editor'];
const BRANCH = 'release/orca';
/** Each plugin's filters in Orca's plugin browser, by what it adds. */
const CATEGORIES = {
  strukt: ['panels', 'commands', 'integrations', 'keybindings'],
  dashboards: ['editors', 'panels', 'integrations'],
  editor: ['editors', 'panels', 'commands', 'keybindings'],
};
/** Orca's install limits: files and bytes per plugin, bytes per panel or editor entry. */
export const LIMITS = { files: 2000, bytes: 50 * 1024 * 1024, entryBytes: 10 * 1024 * 1024 };
/** What a release ships of a plugin's folder. Source, tests and Orca's typings stay on main. */
const SHIPPED = [
  'orca-plugin.json',
  'package.json',
  'README.md',
  'CHANGELOG.md',
  'LICENSE',
  'dist',
  'mcp',
  'templates',
  // The listing's icon, cover and screenshots (orca-plugin.json names them).
  'images',
];
/**
 * A long line full of statements means a script was minified. Long lines of data (an icon's SVG
 * path, an inlined image) have no statements.
 */
const MINIFIED_LINE = 1500;

const args = process.argv.slice(2);
const flags = new Set(args.filter((a) => a.startsWith('--')));
const [pluginArg, versionArg] = args.filter((a) => !a.startsWith('--'));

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

/** Every file under a folder, relative to it. */
function filesOf(dir, base = dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((f) => {
    const full = join(dir, f);
    return statSync(full).isDirectory() ? filesOf(full, base) : [relative(base, full)];
  });
}

/** Problems with a built plugin folder as it would ship. Empty when it can go. */
export function releaseCheck(dir, version) {
  const problems = [];
  const files = SHIPPED.flatMap((f) =>
    existsSync(join(dir, f))
      ? statSync(join(dir, f)).isDirectory()
        ? filesOf(join(dir, f)).map((x) => join(f, x))
        : [f]
      : [],
  );
  const manifest = JSON.parse(readFileSync(join(dir, 'orca-plugin.json'), 'utf8'));
  if (version && manifest.version !== version)
    problems.push(`orca-plugin.json says ${manifest.version}, not ${version}. Bump it on main first.`);
  const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
  if (pkg.version !== manifest.version)
    problems.push(`package.json says ${pkg.version}, orca-plugin.json ${manifest.version}.`);
  if (!existsSync(join(dir, 'LICENSE'))) problems.push('No LICENSE in the plugin folder.');
  if (!existsSync(join(dir, 'dist', 'THIRD_PARTY_NOTICES.md')))
    problems.push('No dist/THIRD_PARTY_NOTICES.md. Build with STRUKT_RELEASE=1.');
  const changelog = existsSync(join(dir, 'CHANGELOG.md'))
    ? readFileSync(join(dir, 'CHANGELOG.md'), 'utf8')
    : '';
  if (!new RegExp(`^## ${manifest.version.replace(/\./g, '\\.')}$`, 'm').test(changelog))
    problems.push(`CHANGELOG.md has no "## ${manifest.version}" section.`);
  const maps = files.filter((f) => f.endsWith('.map'));
  if (maps.length) problems.push(`Source maps would ship: ${maps.join(', ')}.`);
  for (const f of files.filter((x) => /\.(m?js|css)$/.test(x))) {
    const long = readFileSync(join(dir, f), 'utf8')
      .split('\n')
      .find((l) => l.length > MINIFIED_LINE && (l.match(/[;{}]/g) ?? []).length > 40);
    if (long) problems.push(`${f} looks minified (a line of ${long.length} characters).`);
  }
  if (files.length > LIMITS.files) problems.push(`${files.length} files, more than Orca's ${LIMITS.files}.`);
  const bytes = files.reduce((n, f) => n + statSync(join(dir, f)).size, 0);
  if (bytes > LIMITS.bytes) problems.push(`${(bytes / 1048576).toFixed(1)} MiB, more than Orca's 50 MiB.`);
  for (const p of manifest.contributes?.panels ?? []) checkEntry(p.entry);
  for (const e of manifest.contributes?.customEditors ?? []) checkEntry(e.entry);
  function checkEntry(entry) {
    if (!entry) return;
    const folder = join(dir, entry, '..');
    const size = filesOf(folder).reduce((n, f) => n + statSync(join(folder, f)).size, 0);
    if (size > LIMITS.entryBytes)
      problems.push(`${entry} is ${(size / 1048576).toFixed(1)} MiB, more than Orca's 10 MiB.`);
  }
  const v = run(ORCA, ['plugin', 'validate', dir]);
  if (v.status !== 0) problems.push(`orca plugin validate:\n${(v.stdout + v.stderr).trim()}`);
  return { problems, files: files.length, bytes };
}

/**
 * The Orca reference pages print each plugin's description and version, so a version bump needs
 * `pnpm docs:generate` in the same commit, or CI fails on main. Regenerates them and the hosted
 * copy, reports any difference, and puts the files back as they were.
 */
function referenceProblems() {
  const paths = ['docs/user', 'apps/docs/content/docs'];
  run('pnpm', ['--silent', 'docs:generate']);
  run('node', ['apps/docs/scripts/sync-reference.mjs']);
  const changed = git('status', '--porcelain', '--', ...paths);
  if (!changed) return [];
  run('git', ['checkout', '--', ...paths]);
  run('git', ['clean', '-fdq', '--', ...paths]);
  return [
    `The docs reference is out of date:\n${changed}\nRun pnpm docs:generate, then node apps/docs/scripts/sync-reference.mjs, and commit them with the version.`,
  ];
}

function build(plugin) {
  const r = run('node', ['build.mjs'], {
    cwd: join(ROOT, 'plugins/orca', plugin),
    env: { ...process.env, STRUKT_RELEASE: '1' },
  });
  if (r.status !== 0) stop(`Building ${plugin} failed:\n${r.stdout}${r.stderr}`);
}

if (!existsSync(ORCA)) stop(`Orca's command line isn't at ${ORCA}. Install Orca, or set ORCA to its path.`);

if (flags.has('--check-only')) {
  let failed = 0;
  for (const p of PLUGINS) {
    build(p);
    const { problems, files, bytes } = releaseCheck(join(ROOT, 'plugins/orca', p));
    say(
      `${p}: ${files} files, ${(bytes / 1048576).toFixed(1)} MiB. ${problems.length ? 'Not ready:' : 'Ready.'}`,
    );
    for (const x of problems) say(`  - ${x}`);
    failed += problems.length ? 1 : 0;
  }
  // Leave dist/ as a normal build, with maps, for development.
  for (const p of PLUGINS) run('node', ['build.mjs'], { cwd: join(ROOT, 'plugins/orca', p) });
  process.exit(failed ? 1 : 0);
}

if (!PLUGINS.includes(pluginArg ?? '') || !/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(versionArg ?? ''))
  stop(`Give a plugin and a version: pnpm release:orca <${PLUGINS.join('|')}> 0.1.1 [--dry-run]`);
const plugin = pluginArg;
const version = versionArg;
const dir = join(ROOT, 'plugins/orca', plugin);
const id = JSON.parse(readFileSync(join(dir, 'orca-plugin.json'), 'utf8')).id;
const dry = flags.has('--dry-run');

say(`Release ${id} ${version}${dry ? ' (dry run: nothing is committed, tagged or pushed)' : ''}.`);

// 1. The repo: main, clean, the same as origin/main.
run('git', ['fetch', '--quiet', '--tags', 'origin']);
const problems = [];
if (git('rev-parse', '--abbrev-ref', 'HEAD') !== 'main')
  problems.push('Release from main. Switch to main first.');
const clean = !git('status', '--porcelain');
if (!clean) problems.push('There are uncommitted changes. Commit or stash them first.');
const head = git('rev-parse', 'HEAD');
if (run('git', ['rev-parse', 'origin/main']).stdout.trim() !== head)
  problems.push('main differs from origin/main. Push or pull first.');

// 2. The plugin: its checks, then a release build and the release check.
say('Checking the plugin (pnpm orca:test)…');
const t = run('node', ['tooling/scripts/orca-test.mjs', plugin]);
if (t.status !== 0)
  problems.push(`pnpm orca:test ${plugin} failed:\n${t.stdout.trim().split('\n').slice(-15).join('\n')}`);
build(plugin);
const check = releaseCheck(dir, version);
problems.push(...check.problems);
if (clean) problems.push(...referenceProblems());

// 3. The tag: the plugin and its own version, like the Mac app's mac-v<version> (ADR 0072).
const hasBranch = run('git', ['rev-parse', '--verify', '--quiet', `origin/${BRANCH}`]).status === 0;
const tag = orcaTag(plugin, version);
if (
  git('tag', '--list', tag) ||
  run('git', ['ls-remote', '--exit-code', '--tags', 'origin', tag]).status === 0
)
  problems.push(`${tag} exists already. A new release needs a new version.`);
const prerelease = isPrerelease(version);
// Orca's directory lists the newest bare vX.Y.Z tag on origin, so the next one comes from there.
const remoteTags = run('git', ['ls-remote', '--tags', '--refs', 'origin'])
  .stdout.split('\n')
  .map((l) => l.split('refs/tags/')[1])
  .filter(Boolean);
const directoryTag = nextDirectoryTag(remoteTags);
if (git('tag', '--list', directoryTag))
  problems.push(
    `${directoryTag} exists here but not on origin. Delete the local tag first (git tag -d ${directoryTag}).`,
  );

say();
for (const x of problems) say(`✗ ${x}`);
if (!problems.length)
  say(`✓ ${id} ${version}: ${check.files} files, ${(check.bytes / 1048576).toFixed(1)} MiB, ready.`);
say();
say('The plan:');
say(
  `  1. Copy ${SHIPPED.join(', ')} of plugins/orca/${plugin} onto ${BRANCH}${hasBranch ? '' : ' (a new branch, with no history of main)'}.`,
);
say(`  2. Commit "release: ${id} ${version}" there, from main ${head.slice(0, 8)}.`);
say(
  `  3. Tag it ${tag}, add it to the Strukt catalog (orca-catalog.json on ${BRANCH}), and push both after you confirm.`,
);
say(`  4. Make the GitHub ${prerelease ? 'pre-release' : 'release'} ${tag} with the changelog section.`);
say(`  5. Print the catalog entry (orca plugin release-entry), for Orca's own listing too.`);
say(
  `  6. Tag the catalog commit ${directoryTag} and push it with the rest, so Orca's plugin directory lists this release.`,
);
if (problems.length) stop('Fix those first.');
if (dry) {
  run('node', ['build.mjs'], { cwd: dir });
  process.exit(0);
}

// 4. release/orca: a worktree of its own, so main's checkout is never touched.
const wt = mkdtempSync(join(tmpdir(), 'strukt-release-orca-'));
rmSync(wt, { recursive: true, force: true });
// However it ends (a failed step stops the script), the worktree is never left behind.
process.once('exit', () => {
  if (existsSync(wt)) run('git', ['worktree', 'remove', '--force', wt]);
});
if (hasBranch) git('worktree', 'add', '-B', BRANCH, wt, `origin/${BRANCH}`);
else {
  git('worktree', 'add', '--detach', wt);
  run('git', ['checkout', '--orphan', BRANCH], { cwd: wt });
  run('git', ['rm', '-rf', '--quiet', '.'], { cwd: wt });
  writeFileSync(
    join(wt, 'README.md'),
    `# Strukt for Orca releases\n\nBuilt plugins, one folder each, as Orca installs them, and \`orca-catalog.json\`, the Strukt catalog that lists them. Made by \`pnpm release:orca\` from main. The source is on main.\n`,
  );
}
const target = join(wt, 'plugins/orca', plugin);
rmSync(target, { recursive: true, force: true });
for (const f of SHIPPED)
  if (existsSync(join(dir, f))) cpSync(join(dir, f), join(target, f), { recursive: true });
run('git', ['add', '-A'], { cwd: wt });
const c = run('git', ['commit', '--quiet', '-m', `release: ${id} ${version}\n\nBuilt from main ${head}.`], {
  cwd: wt,
});
if (c.status !== 0) stop(`Couldn't commit on ${BRANCH}:\n${c.stdout}${c.stderr}`);
git('-C', wt, 'tag', '-a', tag, '-m', `${id} ${version}`);
say(`Committed and tagged ${tag} on ${BRANCH}.`);
const entry = run(ORCA, ['plugin', 'release-entry', target, '--json']);
if (entry.status !== 0) stop(`orca plugin release-entry failed:\n${entry.stdout}${entry.stderr}`);
const { result } = JSON.parse(entry.stdout);
say(JSON.stringify(result.entry, null, 2));

// The Strukt catalog lists every release, so `orca plugin install <owner.id>` finds it.
const repo = run('gh', ['repo', 'view', '--json', 'nameWithOwner', '-q', '.nameWithOwner']).stdout.trim();
const manifest = JSON.parse(readFileSync(join(dir, 'orca-plugin.json'), 'utf8'));
const pluginKey = orcaPluginKey(repo, manifest.id);
const catalogFile = join(wt, 'orca-catalog.json');
const catalog = existsSync(catalogFile)
  ? JSON.parse(readFileSync(catalogFile, 'utf8'))
  : { catalogVersion: 2, name: 'Strukt for Orca', owner: repo.split('/')[0], plugins: [] };
const source = { kind: 'git', url: `https://github.com/${repo}.git`, ref: BRANCH, path: result.sourcePath };
const next = withCatalogRelease(catalog, {
  id: pluginKey,
  source,
  description: manifest.description,
  categories: CATEGORIES[plugin],
  entry: { ...result.entry, license: 'MIT' },
});
writeFileSync(catalogFile, `${JSON.stringify(next, null, 2)}\n`);
const v = run(ORCA, ['plugin', 'validate', catalogFile]);
if (v.status !== 0) stop(`The catalog isn't valid:\n${v.stdout}${v.stderr}`);
run('git', ['add', 'orca-catalog.json'], { cwd: wt });
const cc = run('git', ['commit', '--quiet', '-m', `catalog: ${pluginKey} ${version}`], { cwd: wt });
if (cc.status !== 0) stop(`Couldn't commit the catalog on ${BRANCH}:\n${cc.stdout}${cc.stderr}`);
say(`Added ${pluginKey} ${version} to the Strukt catalog.`);
git('-C', wt, 'tag', '-a', directoryTag, '-m', `Strukt for Orca catalog: ${pluginKey} ${version}`);
say(`Tagged the catalog ${directoryTag} for Orca's plugin directory.`);

/** --push pushes without asking. With no one to ask (no terminal), nothing is pushed. */
async function confirmPush() {
  if (flags.has('--push')) return true;
  if (!process.stdin.isTTY) return false;
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await rl.question(`\nPush ${BRANCH}, ${tag} and ${directoryTag} to origin? (y/N) `);
  rl.close();
  return answer.trim().toLowerCase() === 'y';
}
if (await confirmPush()) {
  git('-C', wt, 'push', 'origin', BRANCH);
  git('-C', wt, 'push', 'origin', `refs/tags/${tag}`);
  // One tag at a time, never --tags: old local tags would take the bare v namespace.
  git('-C', wt, 'push', 'origin', `refs/tags/${directoryTag}`);
  const notesFile = join(wt, '..', `${tag}-notes.md`);
  writeFileSync(
    notesFile,
    orcaReleaseNotes(readFileSync(join(dir, 'CHANGELOG.md'), 'utf8'), version, {
      repo,
      pluginKey,
    }),
  );
  const { name } = manifest;
  // --latest=false: GitHub's Latest release stays the Mac app's.
  const r = run('gh', [
    'release',
    'create',
    tag,
    '--verify-tag',
    '--latest=false',
    '--title',
    orcaReleaseTitle(name, version),
    '--notes-file',
    notesFile,
    ...(prerelease ? ['--prerelease'] : []),
  ]);
  rmSync(notesFile, { force: true });
  say(
    r.status === 0
      ? `Pushed, with the GitHub ${prerelease ? 'pre-release' : 'release'} ${tag}. Install it with orca plugin install ${pluginKey} once the catalog is added (orca plugin catalog add ${repo} --ref ${BRANCH}).`
      : `Pushed, but the GitHub release failed:\n${r.stdout}${r.stderr}`,
  );
} else
  say(
    `Not pushed. ${BRANCH}, ${tag} and ${directoryTag} are local. Push them with git push origin ${BRANCH} ${tag} ${directoryTag}.`,
  );
git('worktree', 'remove', '--force', wt);
run('node', ['build.mjs'], { cwd: dir });
