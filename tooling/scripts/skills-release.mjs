/**
 * What a Strukt Skills release checks and writes (ADR 0072, ADR 0077), apart from git: the
 * release check of a built skill folder, the Claude Code marketplace file, and the zip a
 * claude.ai upload takes. release-skills.mjs runs them; the tests call them directly.
 *
 * release/skills holds one copy of each skill, the shape every route reads:
 *
 *   .claude-plugin/marketplace.json   the `strukt` marketplace with one plugin, `strukt`, whose
 *                                     source is the branch root, so it carries every skill
 *   skills/<name>/SKILL.md …          what Claude Code's plugin and `npx skills add` both find
 *   README.md
 */
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';

export const SKILLS = ['dashboards'];
export const BRANCH = 'release/skills';
export const MARKETPLACE = 'strukt';
export const PLUGIN = 'strukt';
export const skillsTag = (skill, version) => `skills-${skill}-v${version}`;
export const skillsReleaseTitle = (title, version) => `${title} skill for Claude ${version}`;

/** The front matter keys a skill uploaded to claude.ai may have: any other key is refused there. */
export const UPLOAD_KEYS = ['name', 'description', 'license', 'compatibility', 'metadata', 'allowed-tools'];

/** A long line full of statements means a script was minified. */
const MINIFIED_LINE = 1500;

export function filesOf(dir, base = dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((f) => {
    const full = join(dir, f);
    return statSync(full).isDirectory() ? filesOf(full, base) : [relative(base, full)];
  });
}

/** SKILL.md's front matter: its top-level keys and the simple `key: value` pairs. */
export function frontMatter(md) {
  const m = /^---\n([\s\S]*?)\n---\n/.exec(md);
  if (!m) return null;
  const keys = [];
  const values = {};
  let parent = null;
  for (const line of m[1].split('\n')) {
    const top = /^([A-Za-z][\w-]*):\s*(.*)$/.exec(line);
    const nested = /^ {2}([A-Za-z][\w-]*):\s*(.*)$/.exec(line);
    if (top) {
      keys.push(top[1]);
      parent = top[1];
      values[top[1]] = top[2].replace(/^'(.*)'$/, '$1');
    } else if (nested && parent) values[`${parent}.${nested[1]}`] = nested[2].replace(/^'(.*)'$/, '$1');
  }
  return { keys, values };
}

/** Problems with a built skill folder as it would ship. Empty when it can go. */
export function releaseCheck(dir, { version, changelog = '' } = {}) {
  const problems = [];
  const files = filesOf(dir);
  for (const f of ['SKILL.md', 'LICENSE', 'THIRD_PARTY_NOTICES.md'])
    if (!existsSync(join(dir, f))) problems.push(`No ${f} in the built skill.`);
  const fm = existsSync(join(dir, 'SKILL.md'))
    ? frontMatter(readFileSync(join(dir, 'SKILL.md'), 'utf8'))
    : null;
  if (!fm) problems.push('SKILL.md has no front matter.');
  else {
    const extra = fm.keys.filter((k) => !UPLOAD_KEYS.includes(k));
    if (extra.length) problems.push(`SKILL.md has keys a claude.ai upload refuses: ${extra.join(', ')}.`);
    if (!fm.values.name || !fm.values.description) problems.push('SKILL.md needs a name and a description.');
    // Claude's skill rules: a lowercase name of letters, digits and hyphens up to 64, and a
    // description up to 1024 characters without angle brackets, which an upload refuses.
    const { name = '', description = '' } = fm.values;
    if (name && !/^[a-z0-9-]{1,64}$/.test(name))
      problems.push(`SKILL.md's name "${name}" isn't lowercase letters, digits and hyphens, up to 64.`);
    if (description.length > 1024)
      problems.push(`SKILL.md's description is ${description.length} characters, more than 1024.`);
    if (/[<>]/.test(description))
      problems.push(`SKILL.md's description has < or >, which an upload refuses.`);
    if (version && fm.values['metadata.version'] !== version)
      problems.push(
        `SKILL.md says version ${fm.values['metadata.version']}, not ${version}. Bump package.json first.`,
      );
    if (/\{\{(version|engine)\}\}/.test(readFileSync(join(dir, 'SKILL.md'), 'utf8')))
      problems.push('SKILL.md still has {{version}} or {{engine}} in it. Build it with the skill’s build.');
  }
  if (version && !new RegExp(`^## ${version.replace(/\./g, '\\.')}$`, 'm').test(changelog))
    problems.push(`CHANGELOG.md has no "## ${version}" section.`);
  const maps = files.filter((f) => f.endsWith('.map'));
  if (maps.length) problems.push(`Source maps would ship: ${maps.join(', ')}.`);
  for (const f of files.filter((x) => /\.(m?js|css)$/.test(x))) {
    const text = readFileSync(join(dir, f), 'utf8');
    if (text.includes('sourceMappingURL')) problems.push(`${f} points to a source map.`);
    const long = text
      .split('\n')
      .find((l) => l.length > MINIFIED_LINE && (l.match(/[;{}]/g) ?? []).length > 40);
    if (long) problems.push(`${f} looks minified (a line of ${long.length} characters).`);
  }
  const bytes = files.reduce((n, f) => n + statSync(join(dir, f)).size, 0);
  return { problems, files: files.length, bytes };
}

/** The Claude Code marketplace file: one plugin, the whole branch, every skill in it. */
export function marketplaceJson({ repo, version, description }) {
  return {
    name: MARKETPLACE,
    owner: { name: 'Strukt', url: 'https://strukt.app' },
    metadata: { description: 'Strukt’s skills for Claude.' },
    plugins: [
      {
        name: PLUGIN,
        source: './',
        description,
        version,
        author: { name: 'Strukt', url: 'https://strukt.app' },
        homepage: 'https://strukt.app/skills',
        repository: `https://github.com/${repo}`,
        license: 'MIT',
        // For search and filters in a plugin directory.
        category: 'productivity',
        keywords: ['dashboards', 'artifacts', 'connectors', 'mcp', 'strukt'],
      },
    ],
  };
}

/** The branch's README: what it is and how each route installs from it. */
export function branchReadme(repo) {
  return `# Strukt Skills releases

Built skills, one folder each under \`skills/\`, made by \`pnpm release:skills\` from main. The source is on main.

- Claude Code: \`/plugin marketplace add ${repo}@${BRANCH}\`, then \`/plugin install ${PLUGIN}@${MARKETPLACE}\`.
- npx skills: \`npx skills add ${repo}#${BRANCH}@strukt-dashboards\`, pinned in your \`skills-lock.json\`.
- claude.ai: download \`strukt-<skill>-<version>.zip\` from the GitHub release and upload it in Settings, Capabilities, Skills.

Guide: https://strukt.app/skills
`;
}

/** Zips a built skill as claude.ai takes it: one folder named after the skill, SKILL.md inside. */
export function zipSkill(dir, name, out) {
  const stage = mkdtempSync(join(tmpdir(), 'strukt-skill-zip-'));
  cpSync(dir, join(stage, name), { recursive: true });
  const r = spawnSync('zip', ['-qr', '-X', out, name], { cwd: stage, encoding: 'utf8' });
  rmSync(stage, { recursive: true, force: true });
  if (r.status !== 0) throw new Error(`zip failed: ${r.stderr}`);
  return out;
}
