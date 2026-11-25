/**
 * The real Skills CLI and registry, in a temporary home: search, preview, install in both scopes,
 * update each scope and remove one scope while the other stays. Off by default (it needs the
 * network); run it with STRUKT_REAL_SKILLS=1. It never touches your own ~/.claude or ~/.agents.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { createSkills, npxRunner } from '../src/index';

const REAL = process.env.STRUKT_REAL_SKILLS === '1';
const SOURCE = 'vercel-labs/agent-skills';
const SKILL = 'vercel-react-best-practices';

describe.skipIf(!REAL)('the real Skills CLI in a temporary home', () => {
  const home = mkdtempSync(path.join(tmpdir(), 'strukt-real-skills-'));
  afterAll(() => rmSync(home, { recursive: true, force: true }));
  const repo = path.join(home, 'code', 'app');
  mkdirSync(repo, { recursive: true });
  writeFileSync(path.join(repo, 'package.json'), JSON.stringify({ dependencies: { react: '19' } }));
  execFileSync('git', ['init', '-q'], { cwd: repo });
  const env = {
    ...process.env,
    HOME: home,
    npm_config_cache: path.join(home, '.npm'),
    XDG_CONFIG_HOME: path.join(home, '.config'),
  };
  const skills = createSkills({
    run: npxRunner({ env }),
    home,
    repos: () => [{ id: 'p', name: 'app', root: repo }],
  });
  const inGlobal = path.join(home, '.claude/skills', SKILL, 'SKILL.md');
  const inRepo = path.join(repo, '.claude/skills', SKILL, 'SKILL.md');
  const lock = () => readFileSync(path.join(repo, 'skills-lock.json'), 'utf8');

  it('searches: results, a typo and nothing', { timeout: 120_000 }, async () => {
    expect((await skills.find({ query: 'react', projectId: 'p' })).map((f) => f.name)).toContain(SKILL);
    expect(await skills.find({ query: 'zzqqxx-no-such-thing' })).toEqual([]);
    expect(Array.isArray(await skills.find({ query: 'reactt' }))).toBe(true);
  });

  it('previews without installing', { timeout: 120_000 }, async () => {
    const p = await skills.preview({ source: SOURCE, skill: SKILL });
    expect(p.skillMd).toContain(SKILL);
    expect(existsSync(inGlobal) || existsSync(inRepo)).toBe(false);
  });

  it('installs in both scopes and the repo copy runs there', { timeout: 240_000 }, async () => {
    await skills.install({ source: SOURCE, skill: SKILL, scope: 'global', confirmed: true });
    await skills.install({ source: SOURCE, skill: SKILL, scope: 'p', confirmed: true });
    expect(existsSync(inGlobal)).toBe(true);
    expect(existsSync(inRepo)).toBe(true);
    expect(lock()).toContain(SKILL);
    const [global, app] = skills.installed();
    expect(global!.skills.find((s) => s.name === SKILL)?.overriddenIn).toEqual(['app']);
    expect(app!.skills.find((s) => s.name === SKILL)?.overridesGlobal).toBe(true);
    expect(skills.resolve(repo, path.join(home, 'space'))).toEqual([
      { name: SKILL, origin: 'repo', path: path.dirname(inRepo) },
    ]);
  });

  it('updates each scope', { timeout: 240_000 }, async () => {
    expect(await skills.updates()).toEqual([]);
    await skills.update({ scope: 'global' });
    await skills.update({ scope: 'p' });
    expect(existsSync(inGlobal) && existsSync(inRepo)).toBe(true);
  });

  it('removes one scope and keeps the other, both ways', { timeout: 240_000 }, async () => {
    await skills.remove({ skill: SKILL, scope: 'global' });
    expect(existsSync(inGlobal)).toBe(false);
    expect(existsSync(inRepo)).toBe(true);
    await skills.install({ source: SOURCE, skill: SKILL, scope: 'global', confirmed: true });
    await skills.remove({ skill: SKILL, scope: 'p' });
    expect(existsSync(inRepo)).toBe(false);
    expect(lock()).not.toContain(SKILL);
    expect(existsSync(inGlobal)).toBe(true);
  });

  it('says a missing skill is missing', { timeout: 120_000 }, async () => {
    await expect(
      skills.install({ source: SOURCE, skill: 'no-such-skill-xyz', scope: 'p', confirmed: true }),
    ).rejects.toThrow(`${SOURCE} has no skill called no-such-skill-xyz. Check the name on skills.sh`);
  });
});
