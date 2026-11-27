#!/usr/bin/env node
/**
 * Applies the repo's rulesets from `.github/rulesets/*.json` with the GitHub CLI (ADR 0073). Each
 * file is one ruleset: it is created when GitHub has none with its name, else replaced. Rulesets
 * GitHub has that no file names are listed, never removed.
 *
 *   pnpm repo:rulesets --dry-run   shows what would change
 *   pnpm repo:rulesets             applies them
 *
 * GitHub enforces rulesets on public repos, and on private ones only with a paid plan.
 */
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = fileURLToPath(new URL('../../.github/rulesets', import.meta.url));
const dry = process.argv.includes('--dry-run');

function gh(args, input) {
  const r = spawnSync('gh', args, { encoding: 'utf8', input });
  if (r.status !== 0) {
    if (/Upgrade to GitHub Pro/.test(r.stdout + r.stderr)) {
      console.error(
        'GitHub keeps rulesets for public repos, or private ones on a paid plan. Make the repo public first.',
      );
      process.exit(1);
    }
    console.error(`gh ${args.join(' ')} failed:\n${r.stdout}${r.stderr}`);
    process.exit(1);
  }
  return r.stdout;
}

const repo = gh(['repo', 'view', '--json', 'nameWithOwner', '-q', '.nameWithOwner']).trim();
const existing = JSON.parse(gh(['api', `repos/${repo}/rulesets`]));
const byName = new Map(existing.map((r) => [r.name, r.id]));
const files = readdirSync(DIR).filter((f) => f.endsWith('.json'));
const named = new Set();

for (const file of files) {
  const body = readFileSync(join(DIR, file), 'utf8');
  const { name } = JSON.parse(body);
  named.add(name);
  const id = byName.get(name);
  console.log(`${id ? 'Replace' : 'Create'} "${name}" from ${file}.`);
  if (dry) continue;
  if (id) gh(['api', '-X', 'PUT', `repos/${repo}/rulesets/${id}`, '--input', '-'], body);
  else gh(['api', '-X', 'POST', `repos/${repo}/rulesets`, '--input', '-'], body);
}
for (const r of existing)
  if (!named.has(r.name)) console.log(`"${r.name}" is on GitHub with no file. Left as is.`);
console.log(dry ? 'Dry run: nothing changed.' : `Applied ${files.length} rulesets to ${repo}.`);
