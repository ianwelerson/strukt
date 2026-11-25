// Refreshes Orca's plugin typings in plugins/orca/shared/orca-types from the Orca on this Mac.
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../..', import.meta.url));
const ORCA = process.env.ORCA ?? '/Applications/Orca.app/Contents/Resources/bin/orca';
const out = join(root, 'plugins/orca/shared/orca-types');
const tmp = mkdtempSync(join(tmpdir(), 'orca-types-'));
cpSync(join(root, 'plugins/orca/engine/orca-plugin.json'), join(tmp, 'orca-plugin.json'));
const r = spawnSync(ORCA, ['plugin', 'types', tmp], { encoding: 'utf8' });
if (r.status !== 0 || !existsSync(join(tmp, '.orca/types'))) {
  console.error(r.stderr || r.stdout || 'orca plugin types wrote nothing');
  process.exit(1);
}
for (const d of ['orca', 'orca-frame', 'orca-host', 'orca-services', 'orca-testing', 'orca-worker'])
  cpSync(join(tmp, '.orca/types', d, 'index.d.ts'), join(out, d, 'index.d.ts'));
const version = spawnSync(ORCA, ['--version'], { encoding: 'utf8' }).stdout.trim();
const readme = join(out, 'README.md');
writeFileSync(readme, readFileSync(readme, 'utf8').replace(/\(Orca [\d.]+\)/, `(Orca ${version})`));
rmSync(tmp, { recursive: true, force: true });
console.log(`Orca ${version} typings written to plugins/orca/shared/orca-types`);
