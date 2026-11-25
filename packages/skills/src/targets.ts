/**
 * Skills for every agent (D23.5). Each agent provider's manifest names its skills target: a
 * folder of its own (the Skills CLI installs there by the agent's id, or Strukt links the skill
 * there), extra skill folders handed over at session start, or none. Installs go to every
 * agent's target, and the Skills screen shows which agents get each skill.
 */
import type { SkillsTarget } from '@strukt/providers';
import { existsSync, lstatSync, mkdirSync, rmSync, symlinkSync } from 'node:fs';
import path from 'node:path';

/** An agent and where it reads skills. */
export interface SkillsAgent {
  id: string;
  /** Its name on the Skills screen. */
  name: string;
  target: SkillsTarget;
}

/**
 * Claude's target, the one Strukt's own folders follow: the Skills CLI installs to `.claude/skills`
 * as `claude-code`, and sessions get the rest as extra roots. Used when no agents are given.
 */
export const CLAUDE_SKILLS_AGENT: SkillsAgent = {
  id: 'claude',
  name: 'Claude',
  target: {
    folder: { cliAgent: 'claude-code', global: '~/.claude/skills', repo: '.claude/skills' },
    roots: true,
  },
};

/** The Skills CLI agent Strukt's own lists read from. Every install includes it. */
export const CANONICAL_CLI_AGENT = 'claude-code';

/** `-a <agent>` for each agent the Skills CLI installs to, Claude's folder first. */
export function cliAgentFlags(agents: readonly SkillsAgent[]): string[] {
  const ids = [CANONICAL_CLI_AGENT];
  for (const a of agents) {
    const id = a.target.folder?.cliAgent;
    if (id && !ids.includes(id)) ids.push(id);
  }
  return ids.flatMap((id) => ['-a', id]);
}

/** An agent's own skills folder for a scope: global, or inside a repo. Null when it has none. */
export function agentFolder(
  agent: SkillsAgent,
  where: { global: true; home: string } | { global: false; root: string },
): string | null {
  const f = agent.target.folder;
  if (!f) return null;
  if (where.global) return f.global.startsWith('~/') ? path.join(where.home, f.global.slice(2)) : f.global;
  return f.repo ? path.join(where.root, f.repo) : null;
}

/** Agents with a folder the Skills CLI doesn't know: Strukt links each skill there itself. */
export const linkedAgents = (agents: readonly SkillsAgent[]) =>
  agents.filter((a) => a.target.folder && !a.target.folder.cliAgent);

/** Links a skill's folder into an agent's folder, unless something is there already. */
export function linkSkill(folder: string, name: string, skillPath: string): boolean {
  const link = path.join(folder, name);
  if (existsSync(link) || isLink(link)) return false;
  mkdirSync(folder, { recursive: true });
  symlinkSync(skillPath, link, 'dir');
  return true;
}

/** Removes a link Strukt made; a real folder there is the agent's own and stays. */
export function unlinkSkill(folder: string, name: string): void {
  const link = path.join(folder, name);
  if (isLink(link)) rmSync(link, { force: true });
}

function isLink(p: string): boolean {
  try {
    return lstatSync(p).isSymbolicLink();
  } catch {
    return false;
  }
}

/** Whether an agent gets a skill in this scope: it takes extra roots, or the skill is in its folder. */
export function agentGets(agent: SkillsAgent, folder: string | null, name: string): boolean {
  if (agent.target.roots) return true;
  return folder ? existsSync(path.join(folder, name, 'SKILL.md')) : false;
}

/** "Claude", "Claude and Codex", "Claude, Codex and Kiro". */
export function agentNames(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? '';
  return `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
}
