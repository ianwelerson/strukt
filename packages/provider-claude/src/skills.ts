import type { SdkPluginConfig } from '@anthropic-ai/claude-agent-sdk';
import type { SessionSkill, SkillsTarget } from '@strukt/providers';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

/**
 * Where Claude reads skills (D23.5): its own folders, which the Skills CLI installs to as
 * `claude-code`, plus the skills Strukt hands a session as a plugin.
 */
export const CLAUDE_SKILLS_TARGET: SkillsTarget = {
  folder: { cliAgent: 'claude-code', global: '~/.claude/skills', repo: '.claude/skills' },
  roots: true,
};

/** The plugin name Claude Code shows the skills under (`strukt-skills:<name>`). */
export const SKILLS_PLUGIN = 'strukt-skills';

const safeName = (name: string) => name.replace(/[^A-Za-z0-9_.-]/g, '-').replace(/^\.+/, '') || 'skill';

/**
 * Claude Code loads skills from its folders and from plugins. Skills installed outside the
 * space's checkout reach it as a local plugin: a folder (under the temp folder, readable in the
 * agent sandbox) whose `skills/` links to each skill's real folder. The same set of skills
 * always gets the same folder.
 */
export function skillsPlugin(
  skills: readonly SessionSkill[],
  root = path.join(tmpdir(), 'strukt-skills'),
): SdkPluginConfig {
  const key = createHash('sha256')
    .update(skills.map((s) => `${s.name}\0${s.path}`).join('\n'))
    .digest('hex')
    .slice(0, 16);
  const dir = path.join(root, key);
  const linkDir = path.join(dir, 'skills');
  mkdirSync(path.join(dir, '.claude-plugin'), { recursive: true });
  mkdirSync(linkDir, { recursive: true });
  writeFileSync(
    path.join(dir, '.claude-plugin', 'plugin.json'),
    JSON.stringify(
      { name: SKILLS_PLUGIN, version: '1.0.0', description: 'Skills Strukt hands to this session.' },
      null,
      2,
    ),
  );
  for (const s of skills) {
    const link = path.join(linkDir, safeName(s.name));
    let current: string | null;
    try {
      current = readlinkSync(link);
    } catch {
      current = null;
    }
    if (current === s.path) continue;
    if (current !== null || existsSync(link)) rmSync(link, { recursive: true, force: true });
    symlinkSync(s.path, link, 'dir');
  }
  return { type: 'local', path: dir, skipMcpDiscovery: true };
}
