import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createSkills, parseCheck, parseFind, parseUse, rankForStack } from '../src/index';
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

function setup(updates?: string[]) {
  const home = temp('strukt-home-');
  const repo = temp('harbor-');
  writeFileSync(
    path.join(repo, 'package.json'),
    JSON.stringify({ dependencies: { react: '19', next: '16' } }),
  );
  // A local skill written in the repo, not from the CLI.
  mkdirSync(path.join(repo, '.claude/skills/new-component'), { recursive: true });
  writeFileSync(
    path.join(repo, '.claude/skills/new-component/SKILL.md'),
    '---\nname: new-component\ndescription: Make a component the house way.\n---\n',
  );
  mkdirSync(path.join(home, '.agents/skills/find-skills'), { recursive: true });
  writeFileSync(path.join(home, '.agents/skills/find-skills/SKILL.md'), '---\nname: find-skills\n---\n');
  const run = fakeSkillsCli({ home, ...(updates ? { updates } : {}) });
  const skills = createSkills({ run, home, repos: () => [{ id: 'prj_harbor', name: 'harbor', root: repo }] });
  return { home, repo, run, skills };
}

describe('Skills CLI output', () => {
  it('reads find, use and check output, colors and all', () => {
    expect(
      parseFind(
        '\u001b[2mInstall with\u001b[0m npx skills add <owner/repo@skill>\n\nacme/skills@lint-rules \u001b[36m12K installs\u001b[0m\n└ https://skills.sh/acme/skills/lint-rules\n',
      ),
    ).toEqual([
      {
        source: 'acme/skills',
        name: 'lint-rules',
        installs: '12K installs',
        url: 'https://skills.sh/acme/skills/lint-rules',
      },
    ]);
    expect(
      parseUse(
        'x\n<SKILL.md>\n# Hi\n</SKILL.md>\n\nSupporting files for this skill were downloaded to:\n/tmp/a/b\n',
      ),
    ).toEqual({
      skillMd: '# Hi',
      supportDir: '/tmp/a/b',
    });
    expect(parseCheck('Checking…\n↑ turborepo has an update\n')).toEqual(['turborepo']);
  });

  it('ranks results that match the stack first, then by installs', () => {
    const r = rankForStack(
      [
        { name: 'webapp-testing', source: 'a/b', installs: '31K installs', url: null },
        { name: 'react-email', source: 'a/c', installs: '6.2K installs', url: null },
        { name: 'other', source: 'a/d', installs: '48K installs', url: null },
      ],
      ['react'],
    );
    expect(r.map((x) => x.name)).toEqual(['react-email', 'other', 'webapp-testing']);
  });
});

describe('Skills', () => {
  it('finds through the CLI, ranked for the project’s stack', async () => {
    const { skills, run } = setup();
    const found = await skills.find({ query: 'react', projectId: 'prj_harbor' });
    expect(found.map((f) => f.name)).toEqual(['react-best-practices', 'react-email']);
    expect(run.calls[0]!.args).toEqual(['find', 'react']);
  });

  it('previews SKILL.md and its files without installing, and cleans the temporary copy', async () => {
    const { skills, repo } = setup();
    const p = await skills.preview({ source: 'example/agent-skills', skill: 'react-best-practices' });
    expect(p).toMatchObject({
      name: 'react-best-practices',
      description: expect.stringContaining('React'),
      files: ['SKILL.md', 'rules/hooks.md'],
      command: 'npx skills add example/agent-skills --skill react-best-practices',
    });
    expect(p.skillMd).toContain('Follow these steps.');
    expect(skills.scope('prj_harbor').skills.map((s) => s.name)).toEqual(['new-component']);
    expect(() => readFileSync(path.join(repo, 'skills-lock.json'))).toThrow();
  });

  it('installs into a repo only on your yes: .claude/skills and skills-lock.json', async () => {
    const { skills, repo, run } = setup();
    await expect(
      skills.install({
        source: 'example/agent-skills',
        skill: 'react-best-practices',
        scope: 'prj_harbor',
        confirmed: false as unknown as true,
      }),
    ).rejects.toThrow();
    const view = await skills.install({
      source: 'example/agent-skills',
      skill: 'react-best-practices',
      scope: 'prj_harbor',
      confirmed: true,
    });
    expect(run.calls.at(-1)).toEqual({
      args: [
        'add',
        'example/agent-skills',
        '--skill',
        'react-best-practices',
        '-a',
        'claude-code',
        '-y',
        '--json',
      ],
      cwd: repo,
    });
    const lock = JSON.parse(readFileSync(path.join(repo, 'skills-lock.json'), 'utf8')) as {
      skills: Record<string, { source: string }>;
    };
    expect(lock.skills['react-best-practices']?.source).toBe('example/agent-skills');
    expect(view.skills.map((s) => [s.name, s.source, s.local])).toEqual([
      ['new-component', null, true],
      ['react-best-practices', 'example/agent-skills', false],
    ]);
  });

  it('installs globally with -g, lists by scope and removes', async () => {
    const { skills, home, run } = setup();
    await skills.install({
      source: 'example/testing-skills',
      skill: 'webapp-testing',
      scope: 'global',
      confirmed: true,
    });
    expect(run.calls.at(-1)!.args).toContain('-g');
    expect(run.calls.at(-1)!.cwd).toBe(home);
    expect(skills.installed().map((s) => [s.label, s.skills.map((k) => k.name)])).toEqual([
      ['Global', ['find-skills', 'webapp-testing']],
      ['harbor', ['new-component']],
    ]);
    await skills.remove({ skill: 'webapp-testing', scope: 'global' });
    expect(skills.scope('global').skills.map((k) => k.name)).toEqual(['find-skills']);
  });

  it('refuses sources and names that are not plain', async () => {
    const { skills } = setup();
    await expect(skills.preview({ source: '../x', skill: 'a' })).rejects.toThrow();
    await expect(skills.preview({ source: 'a/b', skill: '--global' })).rejects.toThrow();
  });

  it('reports updates by scope, and suggests searches for the stack', async () => {
    const { skills } = setup(['turborepo']);
    expect(await skills.updates()).toEqual([
      { scope: 'global', skills: ['turborepo'] },
      { scope: 'prj_harbor', skills: ['turborepo'] },
    ]);
    expect(skills.suggestions()).toEqual([
      {
        query: 'react',
        reason: 'harbor uses react',
        project: 'harbor',
        projectId: 'prj_harbor',
        from: 'package.json',
        hidden: false,
      },
      {
        query: 'nextjs',
        reason: 'harbor uses nextjs',
        project: 'harbor',
        projectId: 'prj_harbor',
        from: 'package.json',
        hidden: false,
      },
    ]);
  });

  it('hands a session the global skills and the repo’s ones its checkout lacks', async () => {
    const { skills, repo, home } = setup();
    const worktree = temp('space-');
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
    expect(skills.forSession(repo, worktree)).toEqual([
      { name: 'react-best-practices', path: path.join(repo, '.claude/skills/react-best-practices') },
      { name: 'find-skills', path: path.join(home, '.agents/skills/find-skills') },
    ]);
  });
});
