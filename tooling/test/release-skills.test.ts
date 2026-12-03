// The skills release: the check a built skill must pass, the marketplace file Claude Code reads,
// and the zip claude.ai takes.
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
// @ts-expect-error a plain .mjs module
import * as release from '../scripts/skills-release.mjs';

const root = join(import.meta.dirname, '../..');
const built = join(root, 'skills/dashboards/dist/dashboards');

describe('the skills release', () => {
  execFileSync(process.execPath, ['build.mjs'], { cwd: join(root, 'skills/dashboards'), stdio: 'pipe' });
  const pkg = JSON.parse(readFileSync(join(root, 'skills/dashboards/package.json'), 'utf8')) as {
    version: string;
  };
  const changelog = readFileSync(join(root, 'skills/dashboards/CHANGELOG.md'), 'utf8');

  it('passes the built dashboards skill at its version', () => {
    expect(release.releaseCheck(built, { version: pkg.version, changelog }).problems).toEqual([]);
  });

  it('refuses a front matter key a claude.ai upload refuses, a wrong version and a source map', () => {
    const dir = mkdtempSync(join(os.tmpdir(), 'skill-'));
    cpSync(built, dir, { recursive: true });
    const md = readFileSync(join(dir, 'SKILL.md'), 'utf8').replace(
      'license: MIT',
      'license: MIT\nmodel: opus',
    );
    writeFileSync(join(dir, 'SKILL.md'), md);
    writeFileSync(join(dir, 'assets/page.js.map'), '{}');
    const problems = release.releaseCheck(dir, { version: '9.9.9', changelog }).problems as string[];
    expect(problems).toContain('SKILL.md has keys a claude.ai upload refuses: model.');
    expect(problems.some((p) => p.startsWith('SKILL.md says version'))).toBe(true);
    expect(problems).toContain('CHANGELOG.md has no "## 9.9.9" section.');
    expect(problems).toContain('Source maps would ship: assets/page.js.map.');
  });

  it('refuses a name or a description a claude.ai upload refuses', () => {
    const dir = mkdtempSync(join(os.tmpdir(), 'skill-'));
    cpSync(built, dir, { recursive: true });
    const md = readFileSync(join(dir, 'SKILL.md'), 'utf8')
      .replace(/^name: .+$/m, 'name: Strukt Dashboards')
      .replace(/^description: /m, 'description: Reads .strukt/dashboards/<id>.json. ');
    writeFileSync(join(dir, 'SKILL.md'), md);
    const problems = release.releaseCheck(dir).problems as string[];
    expect(problems.some((p) => p.includes('lowercase letters, digits and hyphens'))).toBe(true);
    expect(problems).toContain("SKILL.md's description has < or >, which an upload refuses.");
  });

  it('writes a marketplace whose one plugin is the branch root', () => {
    const mp = release.marketplaceJson({ repo: 'owner/strukt', version: '0.1.0', description: 'd' });
    expect(mp).toMatchObject({
      name: 'strukt',
      owner: { name: 'Strukt' },
      plugins: [{ name: 'strukt', source: './', version: '0.1.0' }],
    });
    expect(release.skillsTag('dashboards', '0.1.0')).toBe('skills-dashboards-v0.1.0');
    // Both CLIs read a branch with a slash only in these forms; a /tree/ link cuts it at the slash.
    const readme = release.branchReadme('owner/strukt') as string;
    expect(readme).toContain('/plugin marketplace add owner/strukt@release/skills');
    expect(readme).toContain('npx skills add owner/strukt#release/skills@strukt-dashboards');
    expect(readme).not.toContain('/tree/');
  });

  it('zips one folder named after the skill, SKILL.md inside', () => {
    const out = join(mkdtempSync(join(os.tmpdir(), 'zip-')), 'strukt-dashboards-0.1.0.zip');
    release.zipSkill(built, 'strukt-dashboards', out);
    const list = spawnSync('unzip', ['-Z1', out], { encoding: 'utf8' }).stdout.split('\n');
    expect(list).toContain('strukt-dashboards/SKILL.md');
    expect(list).toContain('strukt-dashboards/assets/page.js');
    expect(list.every((f) => !f || f.startsWith('strukt-dashboards/'))).toBe(true);
  });
});
