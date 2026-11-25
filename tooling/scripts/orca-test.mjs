// Checks the Strukt for Orca plugins on this Mac, the way CI would: builds each one, runs its
// own tests with Orca's runner (mocks only, no AI tokens), checks its manifest the way Orca loads
// it, and typechecks it. Needs Orca installed (ORCA, default the app's bundled CLI).
// Usage: pnpm orca:test [engine|dashboards|editor ...]
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../..', import.meta.url));
const ORCA = process.env.ORCA ?? '/Applications/Orca.app/Contents/Resources/bin/orca';
const ALL = ['engine', 'dashboards', 'editor'];
const plugins = process.argv.slice(2).length ? process.argv.slice(2) : ALL;

if (!existsSync(ORCA)) {
  console.error(`Orca's command line isn't at ${ORCA}. Install Orca, or set ORCA to its path.`);
  process.exit(1);
}

const failed = [];
function step(plugin, label, cmd, args) {
  const dir = join(root, 'plugins/orca', plugin);
  process.stdout.write(`${plugin}: ${label}… `);
  const r = spawnSync(cmd, args, { cwd: dir, encoding: 'utf8', timeout: 10 * 60_000 });
  if (r.status === 0) {
    console.log('ok');
    return true;
  }
  console.log('failed');
  console.log(`${r.stdout ?? ''}${r.stderr ?? ''}`.trim().split('\n').slice(-40).join('\n'));
  failed.push(`${plugin}: ${label}`);
  return false;
}

for (const p of plugins) {
  if (!ALL.includes(p)) {
    console.error(`No plugin named ${p}. Plugins: ${ALL.join(', ')}.`);
    process.exit(1);
  }
  if (!step(p, 'build', 'node', ['build.mjs'])) continue;
  step(p, 'tests', ORCA, ['plugin', 'test', '.']);
  step(p, 'manifest', ORCA, ['plugin', 'validate', '.']);
  step(p, 'typecheck', 'pnpm', ['run', 'typecheck']);
}

if (failed.length) {
  console.error(`\n${failed.length} failed: ${failed.join(', ')}`);
  process.exit(1);
}
console.log('\nEvery check passed.');
