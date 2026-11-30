// The built skill: the page script stays under its limit with no zod and no source map, the
// scripts run with Node alone, the notices list every bundled package, and SKILL.md carries the
// version it was built as.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { skillRoot } from './helpers';

const dist = join(skillRoot, 'dist/dashboards');

beforeAll(() => {
  execFileSync(process.execPath, [join(skillRoot, 'build.mjs')], { cwd: skillRoot, stdio: 'pipe' });
}, 120_000);

describe('the built skill', () => {
  it('has the folder every install route ships', () => {
    for (const f of [
      'SKILL.md',
      'LICENSE',
      'THIRD_PARTY_NOTICES.md',
      'references/spec.md',
      'references/widgets.md',
      'references/spec.schema.json',
      'scripts/check-spec.mjs',
      'scripts/build-page.mjs',
      'scripts/local-state.mjs',
      'scripts/repo-config.mjs',
      'assets/page.js',
      'assets/page.css',
    ])
      expect(existsSync(join(dist, f)), f).toBe(true);
  });

  it('keeps the page script readable, small enough, with no zod and no source map', async () => {
    const { MAX_PAGE_BYTES } = (await import('../build.config.mjs')) as { MAX_PAGE_BYTES: number };
    const js = readFileSync(join(dist, 'assets/page.js'), 'utf8');
    expect(statSync(join(dist, 'assets/page.js')).size).toBeLessThan(MAX_PAGE_BYTES);
    expect(js).not.toMatch(/\$ZodType|ZodError/);
    expect(js).not.toContain('sourceMappingURL');
    expect(js.split('\n').length).toBeGreaterThan(1000);
  });

  it('lists every bundled package in the notices', () => {
    const build = JSON.parse(readFileSync(join(dist, 'build.json'), 'utf8')) as { packages: string[] };
    const notices = readFileSync(join(dist, 'THIRD_PARTY_NOTICES.md'), 'utf8');
    expect(build.packages).toEqual(expect.arrayContaining(['react@19.3.1', 'react-dom@19.3.1', 'zod@4.6.7']));
    for (const p of build.packages) expect(notices).toContain(`## ${p.replace(/@(?=[^@]+$)/, ' ')}`);
  });

  it('fills in SKILL.md’s version and engine', () => {
    const md = readFileSync(join(dist, 'SKILL.md'), 'utf8');
    const pkg = JSON.parse(readFileSync(join(skillRoot, 'package.json'), 'utf8')) as { version: string };
    expect(md).toContain(`version: '${pkg.version}'`);
    expect(md).not.toMatch(/\{\{(version|engine)\}\}/);
    expect(md.startsWith('---\nname: strukt-dashboards\n')).toBe(true);
  });

  it('runs its scripts with Node alone', () => {
    const r = spawnSync(
      process.execPath,
      [join(dist, 'scripts/check-spec.mjs'), join(skillRoot, 'missing.json')],
      {
        encoding: 'utf8',
      },
    );
    expect(r.status).toBe(1);
    expect(JSON.parse(r.stdout)).toMatchObject({ ok: false });
  });
});
