// The guide has an entry for every script the skill ships and every capability a page can declare,
// and SKILL.md names every script it tells the agent to run.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { capabilitiesOf } from '../src/scripts/check';
import { skillRoot } from './helpers';

const guide = readFileSync(join(skillRoot, '../../docs/user/skills/dashboards.md'), 'utf8');
const skillMd = readFileSync(join(skillRoot, 'skill/SKILL.md'), 'utf8');
const scripts = readdirSync(join(skillRoot, 'src/scripts'))
  .filter((f) => /^[a-z]+-[a-z]+\.ts$/.test(f))
  .map((f) => f.replace(/\.ts$/, '.mjs'));

describe('the guide', () => {
  it('lists every script, and SKILL.md uses each', () => {
    expect(scripts.sort()).toEqual([
      'build-page.mjs',
      'check-spec.mjs',
      'local-state.mjs',
      'repo-config.mjs',
    ]);
    for (const s of scripts) {
      expect(guide, s).toContain(`\`scripts/${s}\``);
      expect(skillMd, s).toContain(`scripts/${s}`);
    }
  });

  it('lists every capability a page can declare', () => {
    const all = capabilitiesOf({ calls: [], needs: { model: true, keep: true } });
    for (const name of Object.keys(all)) expect(guide, name).toMatch(new RegExp(`\\| \`${name}\` +\\|`));
  });
});
