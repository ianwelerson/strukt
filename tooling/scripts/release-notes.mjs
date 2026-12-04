#!/usr/bin/env node
/**
 * What a release needs from its version and CHANGELOG.md, shared by `pnpm release`, the Start a
 * release workflow and the release workflow (docs/releasing.md).
 *
 *   node tooling/scripts/release-notes.mjs 0.9.1-alpha.1           prints the version's notes
 *   node tooling/scripts/release-notes.mjs 0.9.1-alpha.1 --check   fails when it has no section
 *   node tooling/scripts/release-notes.mjs 0.9.1-alpha.1 --tag-message <file>
 *     adds the tested services' section from the tag's message, and warns when one failed or
 *     wasn't checked
 *
 * A version's notes are its `## 0.9.1-alpha.1` section, else its `## 0.9.1` section. Without
 * `--check`, a version with neither prints the `## Unreleased` section (branch test builds).
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const VERSION = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/;

/**
 * Each product tags its own releases (ADR 0072): the Mac app `mac-v<version>`, each Orca plugin
 * `orca-<plugin>-v<version>` on the release/orca branch. A Mac version tagged `v<version>` before
 * that keeps its tag.
 */
export const MAC_TAG_PREFIX = 'mac-v';
/** The tag a Mac release of `version` gets, or keeps when it was tagged before per-product tags. */
export const macTag = (version, legacyTagExists = false) =>
  legacyTagExists ? `v${version}` : `${MAC_TAG_PREFIX}${version}`;

/** The tag an Orca plugin release gets: its folder (strukt, dashboards, editor) and its version. */
export const orcaTag = (plugin, version) => `orca-${plugin}-v${version}`;

/**
 * The next tag for Orca's plugin directory, which lists a repo at its newest bare `vX.Y.Z` tag and
 * reads the catalog there. These tags mark catalog snapshots, never a product version, so each
 * release takes the next patch after the highest one. `tags` are the repo's tag names. Suffixed
 * tags (old `v0.9.0-alpha.*` ones) don't count: the directory ignores them.
 */
export function nextDirectoryTag(tags) {
  const versions = tags
    .map((t) => /^v(\d+)\.(\d+)\.(\d+)$/.exec(t))
    .filter(Boolean)
    .map((m) => m.slice(1).map(Number))
    .sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]);
  const top = versions.at(-1);
  return top ? `v${top[0]}.${top[1]}.${top[2] + 1}` : 'v0.1.0';
}

/**
 * An Orca plugin release's title: which plugin, and that it is for Orca, the way the Mac app's
 * releases say Strukt for Mac. `Strukt Dashboards plugin for Orca 0.1.0`.
 */
export const orcaReleaseTitle = (name, version) => `${name} plugin for Orca ${version}`;

/** Below 1.0.0, or with a suffix (0.9.1-alpha.1): a GitHub pre-release. */
export const isPrerelease = (version) => version.includes('-') || Number(version.split('.')[0]) < 1;

/** The branch that holds the plugins' built files and their catalog, `orca-catalog.json` (ADR 0072). */
export const ORCA_CATALOG_REF = 'release/orca';

/**
 * An Orca plugin's install key, `owner.id`. Orca takes the publisher from the repository's owner,
 * so the manifest names none, and `orca plugin release-entry` (offline) prints `local.id` instead.
 * `repo` is `owner/name`.
 */
export const orcaPluginKey = (repo, id) => `${repo.split('/')[0]}.${id}`;

/**
 * An Orca plugin release's notes: its changelog section, then how to install it from the Strukt
 * catalog on release/orca. `repo` is `owner/name`, `pluginKey` the plugin's `owner.id`.
 */
export function orcaReleaseNotes(changelog, version, { repo, pluginKey }) {
  const notes = section(changelog, version);
  if (notes === null) throw new Error(`CHANGELOG.md has no "## ${version}" section.`);
  const commands = [
    `orca plugin catalog add ${repo} --ref ${ORCA_CATALOG_REF}`,
    `orca plugin install ${pluginKey}`,
  ];
  return `${notes}\n\n### Install\n\nAdd the Strukt catalog to Orca once, then install the plugin by name:\n\n\`\`\`\n${commands.join('\n')}\n\`\`\`\n`;
}

/**
 * The catalog with one more plugin release: newest first in its plugin's `releases`, and the plugin
 * added when the catalog doesn't list it yet. A version already listed is replaced. Returns a copy.
 */
export function withCatalogRelease(catalog, { id, source, description, categories, entry }) {
  const next = structuredClone(catalog ?? { catalogVersion: 2, plugins: [] });
  let plugin = next.plugins.find((p) => p.id === id);
  if (!plugin) {
    plugin = { id, source, description, releases: [] };
    next.plugins.push(plugin);
  }
  plugin.source = source;
  plugin.description = description;
  if (categories?.length) plugin.categories = categories;
  plugin.releases = [entry, ...plugin.releases.filter((r) => r.version !== entry.version)];
  return next;
}

/** `0.9.1-alpha.1` from `mac-v0.9.1-alpha.1`, `v0.9.1-alpha.1` or `0.9.1-alpha.1`; null for anything else. */
export function parseVersion(input) {
  const version = String(input ?? '')
    .trim()
    .replace(/^(mac-)?v/, '');
  return VERSION.test(version) ? version : null;
}

/**
 * `test` for a version with a suffix (0.9.1-alpha.1, 0.9.1-test.3): it publishes itself as a
 * prerelease once its checks pass. `stable` for 0.9.1: it waits as a draft for a person.
 */
export const channel = (version) => (version.includes('-') ? 'test' : 'stable');

/** The lines under `## <heading>` up to the next `## `, trimmed; null when there is no such heading. */
export function section(changelog, heading) {
  const lines = changelog.split('\n');
  const start = lines.findIndex((l) => l.trim() === `## ${heading}`);
  if (start < 0) return null;
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((l) => l.startsWith('## '));
  return (end < 0 ? rest : rest.slice(0, end)).join('\n').trim();
}

/** The heading that holds a version's notes (`0.9.1-alpha.1`, else `0.9.1`), or null. */
export function notesHeading(changelog, version) {
  const base = version.replace(/-.*$/, '');
  for (const heading of [version, base]) if (section(changelog, heading) !== null) return heading;
  return null;
}

/** What to say when a version has no section of its own or of its base version. */
export function missingSection(version) {
  const base = version.replace(/-.*$/, '');
  const headings = base === version ? `"## ${version}"` : `"## ${version}" or "## ${base}"`;
  return `CHANGELOG.md has no ${headings} section. Add the version's notes first.`;
}

/**
 * What stops a release of `version` from this checkout, in the order `pnpm release` and
 * `pnpm release:local` check it: on main, nothing uncommitted, main the same as origin/main, a
 * changelog section, and its tag free or already on this commit (a re-run). Empty when it can go.
 */
export function releaseProblems({
  version,
  branch,
  dirty,
  head,
  originMain,
  changelog,
  tagCommit,
  tag = macTag(version),
}) {
  const problems = [];
  if (branch !== 'main') problems.push('Release from main. Switch to main first.');
  if (dirty) problems.push('There are uncommitted changes. Commit or stash them first.');
  if (head !== originMain) problems.push('main differs from origin/main. Push or pull first.');
  if (!notesHeading(changelog, version)) problems.push(missingSection(version));
  if (tagCommit && tagCommit !== head)
    problems.push(
      `${tag} exists already, on another commit (${tagCommit.slice(0, 8)}). A tag never moves: release a new version.`,
    );
  return problems;
}

/** A version's notes: its own section, its base version's, else Unreleased's (or empty). */
export function releaseNotes(changelog, version) {
  const heading = notesHeading(changelog, version);
  return section(changelog, heading ?? 'Unreleased') ?? '';
}

/**
 * The tested services' checks (packages/service-checks) live in the tag's message under this
 * heading. `pnpm release` writes them there and the release workflow adds them to the notes.
 */
export const SERVICES_HEADING = '### Tested services';

/** The section for a version whose services weren't checked, and why. */
export const notCheckedSection = (why) => `${SERVICES_HEADING}\n\n**Not checked** for this version: ${why}`;

/** The checks' section from a tag's message, or a Not checked one when it has none. */
export function servicesSection(tagMessage) {
  const lines = String(tagMessage ?? '').split('\n');
  const start = lines.findIndex((l) => l.trim() === SERVICES_HEADING);
  if (start < 0)
    return notCheckedSection('its tag has no check results. Tag it with pnpm release to run them.');
  return lines.slice(start).join('\n').trim();
}

/** A warning for the workflow's log when a service failed or wasn't checked, else null. */
export function servicesWarning(sectionText) {
  if (sectionText.includes('**Failed**'))
    return 'A tested service failed its release check. The notes mark it.';
  if (sectionText.includes('**Not checked**'))
    return 'Some tested services were not checked for this version. The notes say so.';
  return null;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const args = process.argv.slice(2);
  const version = parseVersion(args.find((a) => !a.startsWith('--')));
  const fail = (message) => {
    process.stderr.write(`${message}\n`);
    process.exit(1);
  };
  if (!version) fail('Give a version like 0.9.1 or 0.9.1-alpha.1.');
  const changelog = readFileSync(new URL('../../CHANGELOG.md', import.meta.url), 'utf8');
  if (args.includes('--check')) {
    const heading = notesHeading(changelog, version);
    if (!heading) fail(missingSection(version));
    process.stdout.write(`CHANGELOG.md has a "## ${heading}" section for ${version}.\n`);
  } else {
    let notes = releaseNotes(changelog, version);
    const messageAt = args.indexOf('--tag-message');
    if (messageAt >= 0) {
      const file = args[messageAt + 1];
      let message = '';
      try {
        message = file ? readFileSync(file, 'utf8') : '';
      } catch {
        // No message: the section says the services weren't checked.
      }
      const services = servicesSection(message);
      const warning = servicesWarning(services);
      if (warning) process.stderr.write(`::warning::${warning}\n`);
      notes = `${notes}\n\n${services}`;
    }
    process.stdout.write(`${notes}\n`);
  }
}
