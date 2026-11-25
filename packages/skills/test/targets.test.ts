/**
 * D23.5: skills for other agents. Each agent names its skills target: a folder the Skills CLI
 * installs to, a folder Strukt links into, extra roots at session start, or none.
 */
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readlinkSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { agentNames, CLAUDE_SKILLS_AGENT, cliAgentFlags, createSkills, type SkillsAgent } from '../src/index';
import { fakeSkillsCli } from '../src/testing';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const temp = (prefix: string) => {
  const d = mkdtempSync(path.join(tmpdir(), prefix));
  dirs.push(d);
  return d;
};

const KIRO: SkillsAgent = {
  id: 'kiro',
  name: 'Kiro',
  target: { folder: { cliAgent: 'kiro-cli', global: '~/.kiro/skills', repo: '.kiro/skills' } },
};
const SAMPLE: SkillsAgent = {
  id: 'sample-agent',
  name: 'Sample agent',
  target: { folder: { global: '~/.sample-agent/skills', repo: '.sample-agent/skills' } },
};
const ROOTS: SkillsAgent = { id: 'roots', name: 'Roots agent', target: { roots: true } };
const NONE: SkillsAgent = { id: 'none', name: 'No skills agent', target: {} };

function setup(agents: SkillsAgent[]) {
  const home = temp('strukt-home-');
  const repo = temp('harbor-');
  const run = fakeSkillsCli({ home });
  const skills = createSkills({
    run,
    home,
    repos: () => [{ id: 'prj_harbor', name: 'harbor', root: repo }],
    agents: () => agents,
  });
  return { home, repo, run, skills };
}

describe('skills targets', () => {
  it('passes every agent the Skills CLI knows, Claude’s folder first and once', () => {
    expect(cliAgentFlags([])).toEqual(['-a', 'claude-code']);
    expect(cliAgentFlags([CLAUDE_SKILLS_AGENT, KIRO, SAMPLE, ROOTS, KIRO])).toEqual([
      '-a',
      'claude-code',
      '-a',
      'kiro-cli',
    ]);
    expect(agentNames(['Claude'])).toBe('Claude');
    expect(agentNames(['Claude', 'Kiro', 'Codex'])).toBe('Claude, Kiro and Codex');
  });

  it('installs globally for each agent: the CLI’s folders, and a link for one it doesn’t know', async () => {
    const { home, run, skills } = setup([CLAUDE_SKILLS_AGENT, KIRO, SAMPLE, ROOTS, NONE]);
    const view = await skills.install({
      source: 'example/agent-skills',
      skill: 'react-best-practices',
      scope: 'global',
      confirmed: true,
    });
    expect(run.calls.at(-1)!.args).toEqual([
      'add',
      'example/agent-skills',
      '--skill',
      'react-best-practices',
      '-a',
      'claude-code',
      '-a',
      'kiro-cli',
      '-y',
      '--json',
      '-g',
    ]);
    expect(existsSync(path.join(home, '.kiro/skills/react-best-practices/SKILL.md'))).toBe(true);
    const link = path.join(home, '.sample-agent/skills/react-best-practices');
    expect(lstatSync(link).isSymbolicLink()).toBe(true);
    expect(readlinkSync(link)).toBe(path.join(home, '.claude/skills/react-best-practices'));
    expect(view.skills.find((s) => s.name === 'react-best-practices')!.agents).toEqual([
      'Claude',
      'Kiro',
      'Sample agent',
      'Roots agent',
    ]);

    await skills.remove({ skill: 'react-best-practices', scope: 'global' });
    expect(run.calls.at(-1)!.args).toEqual([
      'remove',
      'react-best-practices',
      '-a',
      'claude-code',
      '-a',
      'kiro-cli',
      '-y',
      '-g',
    ]);
    expect(existsSync(link) || lstatSync(link, { throwIfNoEntry: false })).toBeFalsy();
    expect(existsSync(path.join(home, '.kiro/skills/react-best-practices'))).toBe(false);
  });

  it('installs in a repo to each agent’s repo folder', async () => {
    const { repo, skills } = setup([CLAUDE_SKILLS_AGENT, KIRO, SAMPLE]);
    await skills.install({
      source: 'example/agent-skills',
      skill: 'react-best-practices',
      scope: 'prj_harbor',
      confirmed: true,
    });
    expect(existsSync(path.join(repo, '.kiro/skills/react-best-practices/SKILL.md'))).toBe(true);
    expect(lstatSync(path.join(repo, '.sample-agent/skills/react-best-practices')).isSymbolicLink()).toBe(
      true,
    );
  });

  it('lists only the agents that really get an older skill', () => {
    const { home, skills } = setup([CLAUDE_SKILLS_AGENT, KIRO, NONE]);
    mkdirSync(path.join(home, '.claude/skills/old'), { recursive: true });
    writeFileSync(path.join(home, '.claude/skills/old/SKILL.md'), '---\nname: old\n---\n');
    // Kiro has no copy of it: installed before Kiro was added.
    expect(skills.scope('global').skills.map((s) => [s.name, s.agents])).toEqual([['old', ['Claude']]]);
    expect(skills.agents().map((a) => a.id)).toEqual(['claude', 'kiro', 'none']);
  });

  it('keeps Claude alone when no agents are given, as before', async () => {
    const home = temp('strukt-home-');
    const run = fakeSkillsCli({ home });
    const skills = createSkills({ run, home, repos: () => [] });
    await skills.install({
      source: 'example/agent-skills',
      skill: 'react-best-practices',
      scope: 'global',
      confirmed: true,
    });
    expect(run.calls.at(-1)!.args).toContain('claude-code');
    expect(run.calls.at(-1)!.args.filter((a) => a === '-a')).toHaveLength(1);
    expect(skills.scope('global').skills[0]!.agents).toEqual(['Claude']);
  });

  it('hands a session the skills its agent takes as extra roots', async () => {
    const { repo, skills } = setup([CLAUDE_SKILLS_AGENT]);
    const worktree = temp('wt-');
    mkdirSync(path.join(worktree, '.claude/skills/new-component'), { recursive: true });
    writeFileSync(
      path.join(worktree, '.claude/skills/new-component/SKILL.md'),
      '---\nname: new-component\n---\n',
    );
    await skills.install({
      source: 'example/agent-skills',
      skill: 'react-best-practices',
      scope: 'prj_harbor',
      confirmed: true,
    });
    // Claude reads the checkout's folder itself.
    expect(skills.forSession(repo, worktree).map((s) => s.name)).toEqual(['react-best-practices']);
    // An agent with only extra roots gets the checkout's skills too.
    expect(skills.forSession(repo, worktree, ROOTS.target).map((s) => s.name)).toEqual([
      'new-component',
      'react-best-practices',
    ]);
    // One that reads only its folders, or has no skills, gets none handed over.
    expect(skills.forSession(repo, worktree, KIRO.target)).toEqual([]);
    expect(skills.forSession(repo, worktree, NONE.target)).toEqual([]);
  });
});
