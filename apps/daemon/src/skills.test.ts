import { createDaemonClient } from '@strukt/api';
import { openDatabase, settings } from '@strukt/db';
import { ProviderRegistry } from '@strukt/providers';
import { createFakeProvider } from '@strukt/providers/testing';
import { CLAUDE_SKILLS_TARGET } from '@strukt/provider-claude';
import { CLAUDE_SKILLS_AGENT } from '@strukt/skills';
import { fakeSkillsCli } from '@strukt/skills/testing';
import { createLogger } from '@strukt/shared';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { runDaemon, type RunningDaemon } from './daemon';

const log = createLogger({ level: 'silent' });
const dirs: string[] = [];
let daemon: RunningDaemon | undefined;

afterEach(async () => {
  await daemon?.stop('asked');
  daemon = undefined;
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const temp = (prefix = 'strukt-dmn-skills-') => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
};

describe('Skills in the daemon', () => {
  it("lists Claude's skills target the same way its provider names it (D23.5)", () => {
    expect(CLAUDE_SKILLS_AGENT.target).toEqual(CLAUDE_SKILLS_TARGET);
  });

  it('installs a skill to harbor: skills-lock.json changes and the next session loads it', async () => {
    const fake = createFakeProvider({ id: 'claude', capabilities: { skills: true } });
    const providers = new ProviderRegistry().register(
      { kind: 'agent', id: 'claude', displayName: 'Fake', auth: 'none', tested: true },
      fake,
    );
    const userHome = temp('strukt-user-');
    const started = await runDaemon({
      home: temp(),
      log,
      providers,
      agentSandbox: false,
      governor: false,
      userHome,
      skillsRunner: fakeSkillsCli({ home: userHome }),
    });
    if (started.status !== 'running') throw new Error('expected a fresh daemon');
    daemon = started;
    const harbor = temp('harbor-');
    const project = daemon.core.projects.create({ repoPath: harbor, name: 'harbor' });
    // The space is a separate checkout that branched before the skill was installed.
    const worktree = temp('space-');
    const space = daemon.core.spaces.create({
      projectId: project.id,
      title: 'T',
      branch: 'b',
      base: 'main',
      worktreePath: worktree,
    });
    const app = createDaemonClient({ socketPath: daemon.info.socket, token: daemon.info.token });

    const preview = await app.api.skills.preview.query({
      source: 'example/agent-skills',
      skill: 'react-best-practices',
    });
    expect(preview.skillMd).toContain('react-best-practices');
    await app.api.skills.install.mutate({
      source: 'example/agent-skills',
      skill: 'react-best-practices',
      scope: project.id,
      confirmed: true,
    });
    const lock = JSON.parse(readFileSync(join(harbor, 'skills-lock.json'), 'utf8')) as {
      skills: Record<string, unknown>;
    };
    expect(Object.keys(lock.skills)).toEqual(['react-best-practices']);
    const installed = await app.api.skills.installed.query();
    expect(installed.find((s) => s.scope === project.id)?.skills.map((s) => s.name)).toEqual([
      'react-best-practices',
    ]);

    await app.api.ai.send.mutate({ spaceId: space.id, text: 'hello' });
    expect(fake.started[0]?.skills).toEqual([
      { name: 'react-best-practices', path: join(harbor, '.claude/skills/react-best-practices') },
    ]);
    await app.close();
  });

  it('keeps a project skill out of another project’s space, and saves hidden suggestions', async () => {
    const fake = createFakeProvider({ id: 'claude', capabilities: { skills: true } });
    const providers = new ProviderRegistry().register(
      { kind: 'agent', id: 'claude', displayName: 'Fake', auth: 'none', tested: true },
      fake,
    );
    const userHome = temp('strukt-user-');
    const home = temp();
    const started = await runDaemon({
      home,
      log,
      providers,
      agentSandbox: false,
      governor: false,
      userHome,
      skillsRunner: fakeSkillsCli({ home: userHome }),
    });
    if (started.status !== 'running') throw new Error('expected a fresh daemon');
    daemon = started;
    const harbor = temp('harbor-');
    writeFileSync(join(harbor, 'vitest.config.ts'), 'export default {}');
    writeFileSync(join(harbor, 'jest.config.js'), 'module.exports = {}');
    const other = temp('other-');
    const a = daemon.core.projects.create({ repoPath: harbor, name: 'harbor' });
    const b = daemon.core.projects.create({ repoPath: other, name: 'other' });
    const spaceB = daemon.core.spaces.create({
      projectId: b.id,
      title: 'T',
      branch: 'b',
      base: 'main',
      worktreePath: temp('space-b-'),
    });
    // One name in Global and in harbor: harbor's copy runs in harbor, Global's elsewhere.
    for (const dir of [join(userHome, '.agents/skills/review'), join(harbor, '.claude/skills/review')]) {
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'SKILL.md'), '---\nname: review\n---\n');
    }
    const app = createDaemonClient({ socketPath: daemon.info.socket, token: daemon.info.token });
    await app.api.skills.install.mutate({
      source: 'example/agent-skills',
      skill: 'react-best-practices',
      scope: a.id,
      confirmed: true,
    });
    const installed = await app.api.skills.installed.query();
    expect(installed[0]?.skills.find((s) => s.name === 'review')?.overriddenIn).toEqual([basename(harbor)]);
    await app.api.ai.send.mutate({ spaceId: spaceB.id, text: 'hello' });
    expect(fake.started[0]?.skills).toEqual([
      { name: 'review', path: join(userHome, '.agents/skills/review') },
    ]);

    expect((await app.api.skills.suggestions.query({})).map((s) => [s.query, s.reason, s.hidden])).toEqual([
      ['jest', `${basename(harbor)} uses jest`, false],
      ['vitest', `${basename(harbor)} uses vitest`, false],
    ]);
    await app.api.skills.hideSuggestion.mutate({ query: 'jest', projectId: a.id, hidden: true });
    expect((await app.api.skills.suggestions.query({})).find((s) => s.query === 'jest')?.hidden).toBe(true);
    await app.api.settings.set.mutate({ key: 'skills.suggest', value: false });
    expect(await app.api.skills.suggestions.query({})).toEqual([]);
    await app.close();
    // After a restart, the hidden one stays hidden.
    await daemon.stop('asked');
    const again = await runDaemon({ home, log, providers, agentSandbox: false, governor: false, userHome });
    if (again.status !== 'running') throw new Error('expected a fresh daemon');
    daemon = again;
    expect(daemon.core.settings.get()['skills.hiddenSuggestions']).toEqual({ [a.id]: ['jest'] });
  });

  it('keeps words hidden by an older version hidden in every project', async () => {
    const userHome = temp('strukt-user-');
    const home = temp();
    const providers = new ProviderRegistry();
    const first = await runDaemon({ home, log, providers, agentSandbox: false, governor: false, userHome });
    if (first.status !== 'running') throw new Error('expected a fresh daemon');
    daemon = first;
    const harbor = temp('harbor-');
    const web = temp('web-');
    for (const dir of [harbor, web]) writeFileSync(join(dir, 'jest.config.js'), 'module.exports = {}');
    writeFileSync(join(web, 'vitest.config.ts'), 'export default {}');
    const a = daemon.core.projects.create({ repoPath: harbor, name: 'harbor' });
    const b = daemon.core.projects.create({ repoPath: web, name: 'web' });
    await daemon.stop('asked');
    // As an older version left it: one list of words for every project.
    const raw = openDatabase({ file: join(home, 'strukt.db') });
    raw.db
      .insert(settings)
      .values({
        scope: 'global',
        scopeId: '',
        key: 'skills.hiddenSuggestions',
        value: ['jest'],
        updatedAt: 1,
      })
      .onConflictDoUpdate({
        target: [settings.scope, settings.scopeId, settings.key],
        set: { value: ['jest'] },
      })
      .run();
    raw.close();
    const again = await runDaemon({ home, log, providers, agentSandbox: false, governor: false, userHome });
    if (again.status !== 'running') throw new Error('expected a fresh daemon');
    daemon = again;
    const app = createDaemonClient({ socketPath: daemon.info.socket, token: daemon.info.token });
    const rows = await app.api.skills.suggestions.query({});
    expect(rows.map((s) => [s.projectId, s.query, s.hidden])).toEqual([
      [a.id, 'jest', true],
      [b.id, 'jest', true],
      [b.id, 'vitest', false],
    ]);
    expect(daemon.core.settings.get()['skills.hiddenSuggestions']).toEqual({
      [a.id]: ['jest'],
      [b.id]: ['jest'],
    });
    // Shown again in one project, it stays hidden in the other.
    await app.api.skills.hideSuggestion.mutate({ query: 'jest', projectId: b.id, hidden: false });
    expect((await app.api.skills.suggestions.query({ projectId: a.id }))[0]?.hidden).toBe(true);
    expect((await app.api.skills.suggestions.query({ projectId: b.id })).every((s) => !s.hidden)).toBe(true);
    await app.close();
  });
});
