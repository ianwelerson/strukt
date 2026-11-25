import { existsSync, lstatSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { frontMatterText, readFrontMatter } from '@strukt/shared/front-matter';

/** A skill on disk: a folder holding SKILL.md. */
export interface InstalledSkill {
  name: string;
  description: string;
  /** Absolute path of its folder. */
  path: string;
  /** `owner/repo` from skills-lock.json; null for a local skill or a global one. */
  source: string | null;
  /** In the repo but not in skills-lock.json: written there, "Local, in the repo". */
  local: boolean;
  /** A repo skill whose name Global has too: this copy runs in the repo's spaces. */
  overridesGlobal?: boolean;
  /** A global skill: the projects that run their own copy of the same name instead. */
  overriddenIn?: string[];
  /** The agents that get it, by name (D23.5). */
  agents?: string[];
}

/** `name` and `description` from SKILL.md's front matter (YAML). */
export function frontMatter(md: string): { name?: string; description?: string } {
  const { data } = readFrontMatter(md);
  const name = frontMatterText(data.name);
  const description = frontMatterText(data.description);
  return { ...(name ? { name } : {}), ...(description ? { description } : {}) };
}

/** The skills in one skills folder. */
export function skillsIn(dir: string): { name: string; description: string; path: string }[] {
  if (!existsSync(dir)) return [];
  const out: { name: string; description: string; path: string }[] = [];
  for (const entry of readdirSync(dir).sort()) {
    if (entry.startsWith('.')) continue;
    const folder = path.join(dir, entry);
    try {
      // Symlinks (the CLI links agents to a canonical copy) count when they point at a folder.
      const isDir = lstatSync(folder).isSymbolicLink()
        ? statSync(folder).isDirectory()
        : lstatSync(folder).isDirectory();
      if (!isDir) continue;
      const md = path.join(folder, 'SKILL.md');
      if (!existsSync(md)) continue;
      const fm = frontMatter(readFileSync(md, 'utf8'));
      out.push({ name: entry, description: fm.description ?? '', path: folder });
    } catch {
      // a broken link or unreadable folder
    }
  }
  return out;
}

/** `skills-lock.json` in a repo: skill name → its source. */
export function readLock(root: string): Record<string, { source?: string }> {
  try {
    const lock = JSON.parse(readFileSync(path.join(root, 'skills-lock.json'), 'utf8')) as {
      skills?: Record<string, { source?: string }>;
    };
    return lock.skills ?? {};
  } catch {
    return {};
  }
}

/** Where a repo's skills live: Claude's folder, then the CLI's canonical one. */
export const repoSkillDirs = (root: string) => [
  path.join(root, '.claude', 'skills'),
  path.join(root, '.agents', 'skills'),
];
/** Where global skills live: the CLI's canonical folder, then Claude's. */
export const globalSkillDirs = (home: string) => [
  path.join(home, '.agents', 'skills'),
  path.join(home, '.claude', 'skills'),
];

function unique<T extends { name: string }>(lists: T[][]): T[] {
  const seen = new Set<string>();
  return lists.flat().filter((s) => !seen.has(s.name) && Boolean(seen.add(s.name)));
}

export function repoSkills(root: string): InstalledSkill[] {
  const lock = readLock(root);
  return unique(repoSkillDirs(root).map(skillsIn)).map((s) => ({
    ...s,
    source: lock[s.name]?.source ?? null,
    local: !lock[s.name],
  }));
}

export function globalSkills(home: string): InstalledSkill[] {
  return unique(globalSkillDirs(home).map(skillsIn)).map((s) => ({ ...s, source: null, local: false }));
}
